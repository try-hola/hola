# Contract: dashboard UI behaviors

## Auth (#452)
- On a fresh OIDC callback success: `sessionStorage['hola.sso.loginAt'] = Date.now()`.
- On a 401 within 30 s of `loginAt`: `sessionStorage['hola.sso.rejected'] = JSON {at, reason:'server-rejected-token'}`; status → unauthenticated.
- Login: if `rejected.at` is < 30 s old → no auto-redirect; render "Signed in, but the Hola server rejected the session" + explanation (certificate/identity provider trust; `hola doctor`; LAN guide) + "Try again" button (manual `login()`). After 30 s, a later visit may auto-redirect once (existing `SSO_ATTEMPTED_KEY` guard still applies).
- While unauthenticated, the AppShell (and every poller/SSE inside it) is unmounted.

## Tabs
`<Tabs items=[{id,label}] value onChange idPrefix>` renders `role="tablist"` with `role="tab"` buttons (`aria-selected`, `aria-controls`, roving `tabIndex`); ArrowLeft/Right wrap, Home/End jump; `<TabPanel>` has `role="tabpanel"` + `aria-labelledby`.

## ConfirmDialog
Initial focus on Cancel; Tab/Shift+Tab cycle within the dialog; Escape = cancel unless `busy`; focus returns to the previously focused element on close. Destructive actions pass `danger`.

## LiveStatus (Topbar)
`connected` → "Live" (dot); otherwise "Reconnecting… data may be stale since HH:MM" with `role="status"`.

## Small screens (< 768 px)
Sidebar hidden; Topbar shows a "Menu" button (`aria-expanded`, `aria-controls`) opening the sidebar as an overlay drawer; Escape or navigation closes it.

## PageState
`<PageState kind="loading" label />`, `<PageState kind="empty" title action? />`, `<PageState kind="error" message onRetry />` (`role="alert"` for error).

## Operations overview (Dashboard page)
Sections: Health checks (from diagnostics), Failed jobs (recent failed), Backup coverage, Certificates, Updates. Each row status `ok | attention | unknown` with reason; a failed/missing source renders `unknown`, never `ok`.
