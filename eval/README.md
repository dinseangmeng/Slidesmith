# Style evaluation

Put reference decks and PDFs in `eval/refs/` (private, not committed). A single file is one reference. A sub-folder with several files is one reference learned from all of them.

```bash
bun scripts/eval-styles.ts                  # free: sample slides, draft style from file facts, no AI
bun scripts/eval-styles.ts --only riverside  # references whose name contains "riverside"
bun scripts/eval-styles.ts --analyze --yes  # AI style analysis (spends credits on your OpenRouter key)
bun scripts/eval-styles.ts --analyze --write --judge --yes
```

Any flag that calls an AI model prints a cost estimate and stops unless you add `--yes`. Output goes to `eval/out/<timestamp>/`: `report.md`, `scores.csv`, `results.json` and `index.html` (a contact sheet: reference pages above, generated slides below).
