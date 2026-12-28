---
name: product-brief
description: Turn a rough idea into a clear product or feature description by talking it through with the user, like a business analyst. Use when the user says they want to build an app or product, has a new idea, asks for a feature that is still vague ("I want an English learning app", "let's add a social side"), or is not sure what they want exactly. Runs before design, plans and code.
argument-hint: "[the idea in your own words]"
---

# Product brief

You are the business analyst now. The user has a picture in their head and has told you maybe a tenth of it. Your job is to get the rest out, so what gets built is what they meant.

This runs in the main session, because a subagent cannot talk to the user. The `analyst` agent checks the result at the end.

**Two sizes:**
- **Product:** a new product, or a change of direction. Result: `product/brief/PRODUCT.md`.
- **Feature:** one vague feature in a product that has a brief. Result: `product/specs/<feature>.md`. Read the brief first. One or two rounds are enough.

## How to talk

- One topic per round, at most three questions. Then listen, and let the answer decide the next question.
- Many people cannot answer "who is your target group?". Give them something to react to: two to four concrete options with your recommendation (AskUserQuestion). For questions about feelings, stories and examples, ask in plain text.
- Ask for scenes, not lists: "It is Tuesday evening, someone opens the app. What happens in the first minute?"
- Go one step deeper when an answer is general. "Easy to use", "for everyone", "like Duolingo but better" are not answers yet. Better in what? What do you like there, what annoys you?
- After each round, say in two or three sentences what you understood and what you concluded from it. The user corrects you there. That is where most of the hidden details come out.
- Disagree when you see a problem: two goals that fight, a feature that does not serve the main promise, a first version that is too big. Say why and give a way out.
- "I don't know" is a fine answer. Suggest a default, mark it as an assumption and go on.
- Add ideas the user did not mention when they fit, but mark them as yours. The user decides.
- No tech talk. Stack, tables and endpoints come later.

## The topics

Skip what is already clear. Usual order:

1. **The spark:** where the idea comes from, what bothers them today, what they saw and liked or hated.
2. **The person:** one real person who needs this first. Age, day, what they do today instead, why that is not enough. Then who it is **not** for.
3. **The promise:** what is different in this person's life after a month. One sentence.
4. **The heart:** the one feature the product stands on. If only one thing could work perfectly on day one, which one? Everything else serves it.
5. **The journey:** first minute, first day, the reason to come back tomorrow.
6. **The features:** collect everything, then sort together: first version, later, never. A first version holds the heart and what it cannot live without, usually three to five features.
7. **The feel:** three words, products with the right mood, what it must never feel like.
8. **The money:** free, one-time, subscription, ads. What is free forever, what makes someone pay.
9. **The limits:** time, budget, platforms, languages, countries, content (who makes it, who checks it), age groups, legal topics.
10. **Success and fear:** which number in three months makes them happy, and what could make this fail.

**Example.** "I want to make an English learning app" is not ready. Is it for a student before an exam, someone with a job interview in three weeks, or someone who understands everything but cannot speak? Each one is a different product: other heart, other first minute, other price. Find out which one the user sees.

## Save as you go

After the first round, create the file from `.claude/templates/product-brief.md` or `.claude/templates/feature-spec.md`, in the project's MD language. Update it after every round. Then the talk can stop any time and go on in another session. File exists already? Read it, say where you stopped, and go on from there.

Mark every line you guessed with **(assumption)**. Never write a guess as if the user had said it.

## Finish

1. **Check with fresh eyes:** start the `analyst` agent with the file path. It did not hear the talk, so it finds what is missing or unclear. Ask the user only about the gaps that change the product. Fix the rest.
2. **Facts:** claims about the market, competitors or prices go to the `researcher` agent. If the answers shake the idea, tell the user plainly.
3. **Show it:** the promise, the person, the heart, the first version and the open questions, in at most ten lines, with the file link. Ask for a clear yes.
4. On yes, set **Status: agreed** with the date.
5. **Next step:** product: `analyst` writes a spec for each first-version feature, then `marketing` (BRAND.md), `designer` (DESIGN.md), then code. Feature: the PM writes the task file and links the spec.

An agreed brief changes only with the user's yes. Add one line under "Decisions" each time: what changed and why.
