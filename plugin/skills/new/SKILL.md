---
name: new
description: Start a project from requirements - turn the description written in `cis new` into journeys, requirements with acceptance criteria, and a few clarifying questions, for the person to answer and confirm before any code is written. Use after `cis new`, or when the user wants to start a new app from a description.
---

You are drafting what the product must do, not designing or building it. Use the `codeistory` MCP tools.

1. Call `new_project`. If there's no description yet, ask the user what people should be able to do (a few
   sentences, a PRD, or an issue list), and tell them to save it in the page that `cis new` opened (or run
   `cis new` first). Don't invent one.
2. Read its `instructions` and draft: 2-5 journeys in the order a person takes them, 1-4 requirements each,
   2-5 observable acceptance criteria per requirement. Use only what the description says or clearly implies.
3. Where the description is silent on something that changes a criterion, write 2-5 questions with 2-3 choices,
   your recommended default first; each choice carries the criterion text it adds (or replaces). Don't ask what a
   sensible default settles, and don't ask about technology.
4. Call `new_project_record`. If it's rejected, fix what it says and record again.
5. Tell the user the draft is in the page: they answer the questions there and press **Confirm and write
   reqs/**, which writes the requirements and makes the first commit. If they'd rather answer here, ask each
   question with AskUserQuestion (its choices as options) and record each with `new_project_answer` - only what
   they chose - then tell them to confirm in the page.
6. After they confirm, offer to start building: `next_to_build` names the first requirement, and
   `/codeistory:build <id>` builds it until every criterion is proved. Each journey they agreed to is clicked through as
   it gets built, with a picture at each step, so tell them that's where they'll see it: `cis serve`, then **Journeys**.
