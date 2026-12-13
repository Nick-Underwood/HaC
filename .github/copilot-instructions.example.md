# Copilot instructions example

- Keep changes small and easy to roll back. Don't move services between critical and noncritical unless asked.
- Follow the existing proxy labels and reuse networks where that makes sense.
- If service behavior changes, check the Compose file, deploy workflow, and any related docs or catalog entries.
- Make deploy steps safe to rerun. List required settings and never hardcode credentials.
- Validate the changed files and say what you checked. Keep local instructions out of Git.
