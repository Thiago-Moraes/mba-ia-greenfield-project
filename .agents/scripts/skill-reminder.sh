#!/bin/sh
# Antigravity SessionStart hook — converted from .claude/settings.json (UserPromptSubmit)
# Consumes stdin payload and emits a valid SessionStart JSON response.
cat >/dev/null
printf '%s\n' '{"injectSteps":[{"systemMessage":{"systemMessage":"Identify and activate relevant skills for this task."}}]}'
