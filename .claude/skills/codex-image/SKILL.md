---
name: codex-image
description: Make or edit images with the Codex CLI (illustrations, 3D objects, icons, textures, backgrounds, hero art, social visuals). Use when a task needs a bitmap image for design, marketing, the store or an app. Not for app screens, charts, logos that must be vector, or text-heavy graphics.
argument-hint: "<what to make> <where to save it>"
---

# Images with Codex

Codex draws the image. You write the brief, check the result and place the file.

## When not to use it

- App screens and phone frames: use real screenshots. Generated UI looks wrong.
- Text inside the image: put it on top with HTML, Figma or code.
- Simple shapes and icons that match an existing set: draw them as SVG.
- Real people, other companies' logos or characters, or the style of a living artist.

## Check once per session

```bash
codex --version
```

```bash
codex login status
```

Needs version 0.180.0 or newer (0.163.0 fails with the current model). Too old? Ask the user to run `npm install -g @openai/codex@latest`. Not logged in? The user runs `codex login`. Never ask for a key.

## Make an image

1. Read `design/DESIGN.md` for colors, shape and mood.
2. Write the brief: subject, style, colors as hex, angle, light, background, size, what must not be there. Always add "no text" unless the user wants text.
3. Run it with `-C <target folder>`, so Codex can only write there:

```bash
codex exec -c model_reasoning_effort=low -s workspace-write --ephemeral -C design/assets '$imagegen Create one square image: <brief>. No text. Save it in the current folder as <name>.png. Make only one image, then reply with the file path.' < /dev/null
```

- Only `-s workspace-write` or `-s read-only`. Never switch the sandbox or the approvals off. Something is blocked? Tell the user.
- Put no user data, secrets or unreleased numbers in the prompt.
- Keep the single quotes, or the shell eats `$imagegen`.
- Reference images: add `-i <file>` before `-C`, and say in the brief what to take from them.
- One image takes about a minute. Run up to three at the same time, each with its own file name.
- Transparent background: ask for "a transparent background" and check that the PNG has alpha.

4. **Look at the result** with the Read tool. Check the subject, edges, colors, hands and stray letters. Wrong? Change one thing in the brief and try again, three tries at most.
5. Names are kebab-case and say what it shows: `onboarding-paper-plane.png`. Never overwrite a file that is in use. Add `-v2`.

## Where files go

| For | Folder |
|---|---|
| Product and design system | `design/assets/` |
| Social posts and campaigns | `marketing/assets/` |
| Store pages | `store/screenshots/` |

Coders copy what they need into the app. Every image uses the user's ChatGPT plan, so do not make variants nobody asked for.

Report the file paths and the final brief.
