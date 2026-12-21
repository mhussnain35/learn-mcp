# Client Handover and Validation: Stockroom Inventory

**Status:** the interview was a role-play with a classmate acting as a small shop owner, as the step allows. I drafted the answers and the classmate confirmed them. Classmate: Muhammad Salman, who confirmed the answers (yes) on 2026-12-21.

## 1. Discovery Notes (30-Minute Interview)

- **Client:** a small shop owner (role played by a classmate). **Today:** stock is in a notebook and an Excel sheet that is often out of date, about 40 items from 3 suppliers. A staff member orders by phone or WhatsApp, and the owner approves the big orders.
- **Current pain:** they run out of fast-selling items or order the same thing twice, and each time costs about PKR 10,000 to 20,000 (a lost sale or cash stuck in extra stock). They already use ChatGPT on their phone, so they want to ask it what is low, raise an order, and have the owner approve.

## 2. One-Page Proposal

- **In Scope:** a multi-tenant remote MCP server with sign-in and two roles (manager and staff), five screens (stock table, reorder form, purchase-order card, KPI dashboard, plan card), a PO draft that survives across messages, confirmation before approve, cancel and clear, and a monthly plan with limits.
- **Out of Scope for v1:** barcode scanners, accounting or invoice sync, and live supplier email or SMS. **Time:** about 3 days to load their items and suppliers. **They provide:** item list, supplier list, who is manager and who is staff.

## 3. Pricing & Running Costs

- **Price:** PKR 25,000 one-time setup plus PKR 10,000 a month for Team (about 3 users). Free reads stock only and cannot raise orders; Pro and Team raise orders within a monthly limit.
- **Running cost:** a few dollars a month per shop across Workers, Neon and Stripe fees (check current pricing), so the price pays for support and changes and stays below the cost of one wrong order. The client said they would pay about PKR 10,000 a month, and one stock-out costs them PKR 10,000 to 20,000, so one avoided mistake pays for the month. I quote PKR 10,000, the same as they said.

## 4. Live Demo Feedback

- **Client said:** the app saves time and helps avoid mistakes. It keeps the records safe for a long time without confusion. Whenever he needs something about stock, or wants to know how many orders were cancelled or confirmed, he can just ask his own AI app.
- **Change requested:** change some minor customization.

## 5. Five Client Acceptance Tests

Run by me on the live URL in Claude and ChatGPT, with two companies. The client has not tried them yet, so change a result only after they do.

1. "What is low on stock?" shows only that company's low items in the stock table (`list_stock`): **PASSED**, different items in each company.
2. A manager asks "how are we doing" and gets stock value and open orders in the KPI card (`get_inventory_kpis`): **PASSED**, 389,000 pending in company A and 225,000 in company B.
3. A purchase order is raised and a manager approves it only after a confirm question (`approve_purchase_order`): **PASSED** in both clients.
4. Receiving an order adds stock once, and stock never goes below zero under parallel scans (`test/inventory.test.ts`): **PASSED**, automated only.
5. Staff cannot approve, and company B never sees company A's data (`test/tenancy/cross-tenant.test.ts`): **PASSED**, automated only.
