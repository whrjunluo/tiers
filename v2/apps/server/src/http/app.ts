import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { z, ZodError } from "zod";
import {
  AdjudicateFindingRequestSchema,
  CommitSliceRequestSchema,
  CompleteSliceRequestSchema,
  CreateCheckpointRequestSchema,
  RecordLearningRequestSchema,
  RegisterProjectRequestSchema,
  ResolveDecisionRequestSchema,
  ReviewRequestSchema,
  RollbackRequestSchema,
  RunAgentTurnRequestSchema,
  UpsertSliceRequestSchema,
  UserVerifyRequestSchema,
  VerifyRequestSchema,
  WsClientMessageSchema,
  type OrchestrationEvent,
  type WsServerMessage,
} from "@tiers/contracts";
import { DomainRuleError } from "@tiers/core";
import { GitCommandError } from "@tiers/git-checkpoint";
import {
  ControlPlaneService,
  InvalidInputError,
  NotFoundError,
} from "../service/control-plane.js";

export interface HttpServerOptions {
  token: string;
  host?: string;
  port?: number;
  version?: string;
  webDistDir?: string;
}

export interface RunningHttpServer {
  app: Hono;
  server: ServerType;
  wss: WebSocketServer;
  url: string;
  wsUrl: string;
  close: () => Promise<void>;
}

function timingSafeTokenMatch(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? null;
}

function extractWsToken(req: IncomingMessage): string | null {
  const fromHeader = extractBearerToken(req.headers.authorization);
  if (fromHeader) return fromHeader;
  const rawUrl = req.url ?? "";
  try {
    const parsed = new URL(rawUrl, "http://127.0.0.1");
    return parsed.searchParams.get("token");
  } catch {
    return null;
  }
}

function sendWs(ws: WebSocket, msg: WsServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export function createHttpApp(
  controlPlane: ControlPlaneService,
  options: Pick<HttpServerOptions, "token" | "version" | "webDistDir">,
): Hono {
  const app = new Hono();
  const version = options.version ?? "0.1.0";

  app.onError((err, c) => {
    if (err instanceof ZodError) {
      return c.json(
        { error: "VALIDATION_ERROR", message: err.message, issues: err.issues },
        400,
      );
    }
    if (err instanceof InvalidInputError) {
      return c.json({ error: "INVALID_INPUT", message: err.message }, 400);
    }
    if (err instanceof NotFoundError) {
      return c.json({ error: "NOT_FOUND", message: err.message }, 404);
    }
    if (err instanceof DomainRuleError) {
      return c.json({ error: err.code, message: err.message }, 409);
    }
    if (err instanceof GitCommandError) {
      return c.json(
        { error: "GIT_ERROR", message: err.message, stderr: err.stderr },
        500,
      );
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    return c.json({ error: "INTERNAL_ERROR", message }, 500);
  });

  app.get("/api/v1/health", async (c) => {
    const providers = await controlPlane.listProviders();
    return c.json({
      ok: true as const,
      version,
      lastSequence: controlPlane.getLastSequence(),
      learningCount: controlPlane.listLearnings().length,
      installedProviders: providers.filter((p) => p.installed).length,
    });
  });

  app.use("/api/v1/*", async (c, next) => {
    if (c.req.path === "/api/v1/health") {
      await next();
      return;
    }
    const provided = extractBearerToken(c.req.header("authorization"));
    if (!provided || !timingSafeTokenMatch(options.token, provided)) {
      return c.json({ error: "UNAUTHORIZED", message: "Missing or invalid bearer token" }, 401);
    }
    await next();
  });

  app.get("/api/v1/projects", (c) =>
    c.json({ projects: controlPlane.listProjects() }),
  );

  app.post("/api/v1/projects", async (c) => {
    const body = RegisterProjectRequestSchema.parse(await c.req.json());
    const project = await controlPlane.registerProject(body);
    return c.json({ project }, 201);
  });

  app.get("/api/v1/slices", (c) => {
    const projectId = c.req.query("projectId");
    const status = c.req.query("status");
    return c.json({ slices: controlPlane.listSlices({ projectId, status }) });
  });

  app.post("/api/v1/slices", async (c) => {
    const body = UpsertSliceRequestSchema.parse(await c.req.json());
    const slice = await controlPlane.upsertSlice(body);
    return c.json({ slice }, 201);
  });

  app.get("/api/v1/slices/:id", async (c) => {
    const detail = await controlPlane.getSliceDetailLive(c.req.param("id"));
    return c.json(detail);
  });

  app.post("/api/v1/slices/:id/checkpoints", async (c) => {
    const body = CreateCheckpointRequestSchema.parse(await c.req.json());
    const checkpoint = await controlPlane.createCheckpoint({
      sliceId: c.req.param("id"),
      ...body,
    });
    return c.json({ checkpoint }, 201);
  });

  app.get("/api/v1/slices/:id/diff", async (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to") ?? "WORKING_TREE";
    const diff = await controlPlane.getDiff(c.req.param("id"), from, to);
    return c.json(diff);
  });

  app.post("/api/v1/slices/:id/rollback", async (c) => {
    const body = RollbackRequestSchema.parse(await c.req.json());
    const result = await controlPlane.rollback(
      c.req.param("id"),
      body.checkpointId,
    );
    return c.json(result);
  });

  app.post("/api/v1/slices/:id/verify", async (c) => {
    const body = VerifyRequestSchema.parse(await c.req.json());
    const verification = await controlPlane.runVerification({
      sliceId: c.req.param("id"),
      ...body,
    });
    return c.json({ verification }, 201);
  });

  app.post("/api/v1/slices/:id/reviews", async (c) => {
    const body = ReviewRequestSchema.parse(await c.req.json());
    const session = await controlPlane.requestReview({
      sliceId: c.req.param("id"),
      ...body,
    });
    return c.json({ session }, 201);
  });

  app.patch("/api/v1/findings/:id", async (c) => {
    const body = AdjudicateFindingRequestSchema.parse(await c.req.json());
    const finding = controlPlane.adjudicateFinding({
      findingId: c.req.param("id"),
      ...body,
    });
    return c.json({ finding });
  });

  app.post("/api/v1/decisions/:id/resolve", async (c) => {
    const body = ResolveDecisionRequestSchema.parse(await c.req.json());
    const decision = controlPlane.resolveDecision({
      decisionId: c.req.param("id"),
      ...body,
    });
    return c.json({ decision });
  });

  app.post("/api/v1/slices/:id/user-verify", async (c) => {
    const raw = await c.req.text();
    const body = raw ? UserVerifyRequestSchema.parse(JSON.parse(raw)) : {};
    const slice = controlPlane.userVerifySlice(c.req.param("id"), body.note);
    return c.json({ slice });
  });

  app.post("/api/v1/slices/:id/complete", async (c) => {
    const raw = await c.req.text();
    const body = raw ? CompleteSliceRequestSchema.parse(JSON.parse(raw)) : {};
    const slice = await controlPlane.completeSlice({
      sliceId: c.req.param("id"),
      residualRisks: body.residualRisks ?? null,
      allowUnverified: body.allowUnverified ?? false,
    });
    return c.json({ slice });
  });

  app.get("/api/v1/providers", async (c) => {
    const providers = await controlPlane.listProviders();
    return c.json({ providers });
  });

  app.post("/api/v1/providers/rescan", async (c) => {
    const providers = await controlPlane.rescanProviders();
    return c.json({ providers });
  });

  app.post("/api/v1/providers/reset", async (c) => {
    const providers = await controlPlane.resetProviderHealth();
    return c.json({ providers });
  });

  app.post("/api/v1/providers/:agent/reset", async (c) => {
    const providers = await controlPlane.resetProviderHealth(
      c.req.param("agent"),
    );
    return c.json({ providers });
  });

  app.post("/api/v1/providers/:agent/probe", async (c) => {
    const raw = await c.req.text();
    const body = raw
      ? z
          .object({ timeoutMs: z.number().int().positive().optional() })
          .parse(JSON.parse(raw))
      : {};
    const result = await controlPlane.probeProvider(c.req.param("agent"), {
      timeoutMs: body.timeoutMs,
    });
    return c.json(result);
  });

  app.post("/api/v1/providers/:agent/install", async (c) => {
    const result = await controlPlane.installOrUpgradeProvider(
      c.req.param("agent"),
      "install",
    );
    return c.json(result);
  });

  app.post("/api/v1/providers/:agent/upgrade", async (c) => {
    const result = await controlPlane.installOrUpgradeProvider(
      c.req.param("agent"),
      "upgrade",
    );
    return c.json(result);
  });

  app.post("/api/v1/reviews/:id/cancel", (c) => {
    const cancelled = controlPlane.cancelReview(c.req.param("id"));
    return c.json({ cancelled });
  });

  app.get("/api/v1/slices/:id/turns", (c) => {
    const turns = controlPlane.listAgentTurns(c.req.param("id"));
    return c.json({ turns });
  });

  app.post("/api/v1/slices/:id/turns", async (c) => {
    const body = RunAgentTurnRequestSchema.parse(await c.req.json());
    const turns = await controlPlane.runAgentTurns({
      sliceId: c.req.param("id"),
      ...body,
    });
    return c.json({ turns }, 201);
  });

  app.post("/api/v1/turns/:id/cancel", (c) => {
    const cancelled = controlPlane.cancelAgentTurn(c.req.param("id"));
    return c.json({ cancelled });
  });

  app.get("/api/v1/slices/:id/presets", (c) => {
    const presets = controlPlane.getVerificationPresets(c.req.param("id"));
    return c.json({ presets });
  });

  app.get("/api/v1/slices/:id/git-status", async (c) => {
    const gitStatus = await controlPlane.getSliceGitStatus(c.req.param("id"));
    return c.json({ gitStatus });
  });

  app.post("/api/v1/slices/:id/commit", async (c) => {
    const body = CommitSliceRequestSchema.parse(await c.req.json());
    const commit = await controlPlane.commitSlice(c.req.param("id"), body);
    return c.json({ commit }, 201);
  });

  app.get("/api/v1/learnings", (c) => {
    const projectId = c.req.query("projectId");
    return c.json({ learnings: controlPlane.listLearnings(projectId) });
  });

  app.post("/api/v1/learnings", async (c) => {
    const body = RecordLearningRequestSchema.parse(await c.req.json());
    const learning = controlPlane.recordLearning(body);
    return c.json({ learning }, 201);
  });

  if (
    options.webDistDir &&
    fs.existsSync(path.join(options.webDistDir, "index.html"))
  ) {
    const canonicalWebRoot = fs.realpathSync(options.webDistDir);
    const indexFile = path.join(canonicalWebRoot, "index.html");

    app.get("*", (c) => {
      if (c.req.path.startsWith("/api/") || c.req.path === "/ws") {
        return c.notFound();
      }
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(c.req.path);
      } catch {
        return c.text("Bad Request", 400);
      }
      if (decodedPath.includes("..")) {
        return c.text("Forbidden", 403);
      }
      const relative = decodedPath.replace(/^\/+/, "");
      const candidate = path.resolve(
        canonicalWebRoot,
        relative || "index.html",
      );
      const relCheck = path.relative(canonicalWebRoot, candidate);
      if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
        return c.text("Forbidden", 403);
      }

      let fileToServe: string | null = null;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const realCandidate = fs.realpathSync(candidate);
        const realRel = path.relative(canonicalWebRoot, realCandidate);
        if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
          return c.text("Forbidden", 403);
        }
        fileToServe = realCandidate;
      } else if (!path.extname(relative)) {
        fileToServe = indexFile;
      }

      if (!fileToServe) {
        return c.notFound();
      }

      const ext = path.extname(fileToServe).toLowerCase();
      const mime = MIME_TYPES[ext] ?? "application/octet-stream";
      const cacheControl =
        fileToServe === indexFile
          ? "no-cache"
          : relative.startsWith("assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache";
      const data = fs.readFileSync(fileToServe);
      return new Response(data, {
        status: 200,
        headers: {
          "content-type": mime,
          "cache-control": cacheControl,
        },
      });
    });
  }

  return app;
}

export async function startHttpServer(
  controlPlane: ControlPlaneService,
  options: HttpServerOptions,
): Promise<RunningHttpServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 48100;
  const app = createHttpApp(controlPlane, {
    token: options.token,
    version: options.version,
    webDistDir: options.webDistDir,
  });

  const wss = new WebSocketServer({ noServer: true });
  const subscribedClients = new Map<WebSocket, number>();

  const onEvent = (event: OrchestrationEvent) => {
    for (const [client, lastSent] of subscribedClients.entries()) {
      if (event.sequence > lastSent) {
        sendWs(client, { type: "event", event });
        subscribedClients.set(client, event.sequence);
      }
    }
  };

  const onProgress = (progress: {
    sliceId: string;
    channel: "verify" | "review";
    payload: Record<string, unknown>;
  }) => {
    for (const client of subscribedClients.keys()) {
      sendWs(client, {
        type: "progress",
        sliceId: progress.sliceId,
        channel: progress.channel,
        payload: progress.payload,
      });
    }
  };

  controlPlane.on("event", onEvent);
  controlPlane.on("progress", onProgress);

  wss.on("connection", (ws) => {
    ws.on("message", (data) => {
      try {
        const parsed = WsClientMessageSchema.parse(
          JSON.parse(data.toString("utf8")),
        );
        if (parsed.type === "ping") {
          sendWs(ws, { type: "pong" });
          return;
        }
        if (parsed.type === "subscribe") {
          const missed = controlPlane.replayEvents(parsed.lastSequence);
          let highest = parsed.lastSequence;
          for (const event of missed) {
            sendWs(ws, { type: "event", event });
            highest = Math.max(highest, event.sequence);
          }
          subscribedClients.set(ws, highest);
          sendWs(ws, { type: "replay_complete", lastSequence: highest });
        }
      } catch (err) {
        sendWs(ws, {
          type: "error",
          message: err instanceof Error ? err.message : "Invalid WS message",
        });
      }
    });

    ws.on("close", () => {
      subscribedClients.delete(ws);
    });
  });

  const server = await new Promise<ServerType>((resolve) => {
    const srv = serve(
      {
        fetch: app.fetch,
        port: requestedPort,
        hostname: host,
      },
      () => {
        resolve(srv);
      },
    );
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = extractWsToken(req);
    if (!token || !timingSafeTokenMatch(options.token, token)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  const addr = server.address() as AddressInfo | null;
  const boundPort = addr?.port ?? requestedPort;
  const url = `http://${host}:${boundPort}`;
  const wsUrl = `ws://${host}:${boundPort}/ws`;

  return {
    app,
    server,
    wss,
    url,
    wsUrl,
    close: async () => {
      controlPlane.off("event", onEvent);
      controlPlane.off("progress", onProgress);
      for (const client of wss.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}
