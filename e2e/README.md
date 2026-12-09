# Browser tests

These open the website in a real browser and click through it the way a person would. They run on every pull request, as part of the `check` job. If one fails, the pull request cannot be merged.

## What is checked

| Test | What must happen |
|---|---|
| A receptionist can sign in and sign out | The dashboard opens, then the sign-in screen returns |
| A wrong password does not get in | An error is shown and no dashboard |
| Someone not signed in opens the bookings screen | They are sent to the sign-in screen |
| A coach | Is not offered the payments screen, even by typing its address |
| Book a ride for a child, pay at the office | Book is disabled until a ride is chosen; the place is held |
| Take the payment | A receipt shows the amount and VAT; nothing is left to collect; the booking is Confirmed |
| Cancel and refund | The refund is recorded and the booking is Cancelled |
| A script error in the browser | The portal reports it to the API, which writes it to the server log |

Everything else on the website is **not** covered by these tests. Test it by hand.

## When one fails on GitHub

Open the pull request, click **Details** next to `check`, then open the run's **Summary** and download `browser-test-report`. Unzip it and open `playwright-report/index.html`: it shows the failing step and a screenshot.

## Run them on your computer

Start the database (`docker compose up -d db`), then from the project folder:

```
npm ci
npx playwright install chromium     # once
npm run test:e2e
npx playwright show-report          # the results as a web page
```

To watch the browser while it works: `npm run test:e2e -- --headed`.

They use their own database (`trot_e2e_test`, rebuilt every run) and ports 3100 and 5174, so your data and your running app are not touched. Nothing is emailed.

## Adding a test

Each file in `tests/` reads like a test case: open a screen, click or type, then `expect` what should be seen. Find things by the words on the screen (button names, headings, field labels).
