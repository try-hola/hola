# Observing an unaided install

Requires owner authorization. For the observer. The point is to watch what a person does with
the public documentation alone, so the most useful thing the observer can do is nothing.

## Ground rules

- Only the public documentation is allowed: the repository README and the pages it links. No
  private notes, no chat with the maintainers, no search for answers outside those pages.
- **Do not help.** Do not point, hint, confirm or correct. If the participant asks a question,
  write it down and answer "what would you try next?". Help is allowed only to end the session
  safely (to stop something that is about to lose data), and the step is then recorded as
  assisted.
- Record the time each step starts and ends, and every place the participant stopped, reread
  something or guessed.

## Script

1. **Install.** The participant has a host and a laptop. They install the `hola` command and set
   up the server from the documentation. Done when the dashboard opens and they can sign in.
2. **First app.** They install one app from the catalog and open it.
3. **Update.** They check for an update with `hola update --check` and apply one if there is one.
4. **Backup.** They find where backups are configured and describe what would be restored.

For each step record pass, fail, assisted or not attempted. A step the participant gives up on
is a fail, not a skip.

## Notes to take

- Exact wording of any error that appeared (remove addresses and hostnames before writing it).
- Where the documentation was wrong, missing or confusing.
- What the participant expected to happen and what did happen.

## After the session

Move the notes into [FEEDBACK.md](FEEDBACK.md) items, one per issue, then update `outcomes.json`
by hand with the categories and outcomes only. Run
`bun run --cwd packages/release preview check` before committing.
