# Project Glossary

## Fulfillment

A Fulfillment is the business commitment to prepare and hand off an accepted request.

- Avoid: delivery, when referring to the Fulfillment aggregate.
- Mapping: `fulfillment_id` -> Fulfillment identifier.
- Mapping: `delivery_id` -> Transport Delivery identifier; it is not interchangeable with `fulfillment_id`.

```markdown
## Example Heading Inside A Fence
This must not appear in the heading index.
```

## Billing

UNRELATED_BILLING_BODY must never be returned when only Fulfillment is loaded.
