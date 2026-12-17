---
name: review-api-security
description: Review a REST API implementation for common security risks
argument-hint: "[API folder or file]"
agent: agent
---

Review the REST API implementation in ${input:scope:src/app} identified by ${input:focus}. If no path is provided, ask which folder or file to review.

Check authentication, authorization, input validation, sensitive-data handling, and rate limiting. Do not claim that a control exists unless the available code demonstrates it.

Return a Markdown TODO list grouped by high, medium, and low priority.
