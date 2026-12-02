# Beverly PUE

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Authorised operations staff manage battery swaps, stock, appliance sales, and repayments. Super admins manage whether manual appliance repayments are available.

## Product Purpose

Give staff one place to track battery swaps and appliance contracts, collect repayments, and follow up on exceptions.

## Operating Context

Staff work from the PUE Hub. The battery workspace covers sites, stations, bikes, batteries, and riders. The appliance workspace covers catalogue, serialized inventory, sales, schedules, receipts, and recovery.

## Capabilities and Constraints

Scheduled repayments use selected months and their recorded amounts. Paystack settlement depends on provider verification. Physical switching requires provider confirmation, and missing telemetry stays unknown.

## Evidence on Hand

The [router](src/router/index.ts) identifies the staff workflows. [DESIGN.md](DESIGN.md) records the workspace design system.

## Product Principles

- Keep the next operational action and its status visible.
- Preserve the agreed contract amount when customers pay early.
- Distinguish provider-confirmed outcomes from pending requests.

## Accessibility & Inclusion

Follow Beverly’s WCAG AA target, with keyboard navigation, visible focus, and touch-friendly controls.
