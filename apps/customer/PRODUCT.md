# Beverly Customer portal

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Beverly customers manage their own wallet, meters, purchases, and eligible appliance repayments.

## Product Purpose

Help customers understand what they owe, pay for the services available to their account, and verify the outcome.

## Operating Context

Customers sign in to view their meters, transaction history, and receipts. The appliance repayments entry is available for an active plan linked to an approved meter. The repayment page shows the schedule and available receipts and can return from hosted Paystack checkout.

## Capabilities and Constraints

Customers choose unpaid months at the recorded price. A checkout return does not prove settlement. The API checks ownership before exposing repayment information and receipts.

## Evidence on Hand

See the [Customer router](src/router/index.ts) and [repayment page](src/views/AppliancePayments.vue) for the implemented entry points.

## Product Principles

- Show customers only records they are authorised to see.
- Show exactly what a payment covers before checkout.
- Make verification and receipts easy to find after payment.

## Accessibility & Inclusion

Follow Beverly’s WCAG AA target and support keyboard operation and mobile web.
