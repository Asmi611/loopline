# Rules for AI agents
1. Read docs/contract/BLUEPRINT.md before editing. It wins over anything else.
2. Edit only the paths named in the card. If another file is needed, STOP and say which.
3. Never edit hot files (BLUEPRINT section 2). Never add dependencies.
4. Status changes only through applyTransition(). Never UPDATE incidents.status directly.
5. SQL is parameterised. Every route checks role and ownership on the server. Validate input with zod.
6. Synthetic data only. Never print or commit secrets. Never open .env.
7. Write tests with the factories. Never weaken a test to make it pass.
8. Never run git push, git reset --hard or delete files outside the card's paths.
9. Plan first; wait for "go"; then run npm run check and show the real output.
