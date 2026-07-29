# 风险自适应外部评审设计

## 目标

让窄范围 bug 修复和普通迭代以本地可验证证据快速收尾；外部评审变成用户可选择的风险加固，而不是默认的串行完成门。

## 决策

1. `requirements.external_review` 默认保持 `false`。L0/L1、L2、L3 的等级、业务领域关键词或 `requirements.business=true` 都不会隐式把它设为 `true`。
2. 真实业务闭环继续要求 `context.environment=real`、本地测试、请求/守卫演练与 codegraph（或记录的人工影响面降级）；只移除「business 必须 external_review」这个耦合。
3. 用户明确要求发布前外部复审，或主流程经风险判断主动建议且用户接受时，才设置 `requirements.external_review=true`。一旦显式设置，现有 24 小时冻结 fingerprint、双家族 quorum / 平台双模型 fallback 校验保持不变。
4. 外部交叉评审仍可在本地测试完成后并行运行。超时、provider degraded 或失败记录为评审降级事实；当它不是显式完成门时，不阻塞 `complete`。
5. `external_agent.py` 的显式 `--cross-review`、small-fix profile、provider 健康与平台 fallback 合同不改变；改变的是 dev-workflow 何时要求调用它，以及 controller 对 `business=true` 的完成条件。

## 边界与错误处理

- 不把本地 checklist 标成外部 quorum，也不删除用户显式选择的外部评审门。
- `requirements.external_review=true` 时，缺失、过期、篡改或不满足策略的评审证据仍必须拒绝完成。
- 业务闭环证据缺失仍必须拒绝完成，即使外部评审关闭。

## 验收

- `business=true`、`external_review=false` 的真实业务任务可在具备本地业务证据后完成。
- 显式 `external_review=true` 的任务仍因缺少或无效评审证据无法完成。
- 文档明确：小修复与普通 L2 默认走本地 TDD、影响面审查和内置 checklist；外部复审仅按需启用。
