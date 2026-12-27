---
title: Voice calls with PR3, my local AI assistant
date: 2026-12-27
tags: [rust, ai, security]
image: asset/pr3-call.jpg
image_alt: PR3 voice call on Android with captions explaining how AI learns from examples.
summary: I added voice calls to PR3 on Mac, iPhone and Android. Here's how on-device speech works and how PR3 turns photos of tables into Excel files offline.
---

I can now switch from typing to talking with [PR3](https://github.com/PooyaEimandar/PR3), my local AI assistant. I tap the phone icon next to the microphone and pick up where I left off. PR3 answers out loud and shows captions.

## How voice calls work in PR3

At first, I let the speech model write the answers. Sometimes it introduced itself for no reason or repeated my question back to me.

Now the speech model listens and speaks. The chat model writes the replies. Voice and text share the same conversation, memory, tools and web settings.

In this Android demo, I asked PR3 to explain AI to a five-year-old in one sentence.

<img src="https://raw.githubusercontent.com/PooyaEimandar/PR3/main/pr3.gif" alt="PR3 compares learning from examples to learning to draw by looking at pictures" width="320" height="628" loading="lazy" decoding="async">

Speech runs on your device using LFM3-Omni-2B, a 1.61 GB download. Calls work on Macs, iPhones and Android phones with about 8 GB of memory or more. They support 19 languages. Persian isn't one of them yet.

In early December, I timed the gap between the end of my question and the start of PR3's reply. It was about 0.3 seconds on my M2 Max and 1.7 to 1.9 seconds on a Galaxy S25 Ultra. **I haven't timed the new version yet.**

## Turn photos of tables into Excel files offline

Attach up to 12 photos and ask PR3 to make a spreadsheet. It works offline without a chat model.

PR3 can miss a decimal point or skip a row. Tap a cell to see where the number came from in the photo. Correct any errors before you export the `.xlsx` file.

You can also ask about an existing workbook. PR3's code does the math. The model explains the results and can't edit cells. PR3 can suggest missing formulas and saves changes to a copy.

## Testing Deep Work on 36 tasks

I tested the same 36 tasks with Deep Work on and off. Both tests used Qwen4-35B-A3B, PR3's default model on computers with at least 48 GB of memory.

| Test | Deep Work off | Deep Work on |
| --- | --- | --- |
| Solved on the first run | 11 of 36 | 28 of 36 |
| Solved on the second run | 9 of 36 | 30 of 36 |
| Typical time per task | 14 seconds | 2 minutes |

Deep Work lets the model plan each step, use tools for up to 40 rounds and see more of the conversation. It solved more tasks, but most questions don't need two minutes. That's why Deep Work is off by default. You can turn it on in the message box.

## Can PR3 fix its own Rust code?

I put old bugs back into PR3 and described the symptoms without saying where to look. With Deep Work on, Qwen4 fixed **11 of the 12 bugs it tried**. It hit the 25-minute limit on the last one. I still have nine more to test.

That settled a question from [my comparison of Rust and C](pr3.md). I'm keeping PR3 in Rust, and it will use Rust by default when writing programs.

## Checking permissions and device sync with Verus

PR3's core decides when the model needs your approval. I use [Verus](https://github.com/verus-lang/verus) to prove that these rules hold for every possible input.

Verus also checks three rules for syncing devices. Only the owner can change an item. Deleted items stay deleted. Older versions can't overwrite newer ones.

These proofs run on every code change and cover only the approval and sync rules.

## Other updates

- PR3 searches the PDFs, Word files and folders you allow. It cites the page or passage it used.
- If PR3 remembers something you told it about yourself, you can select **Undo**.
- PR3 can reuse earlier research and show when it saved each page.
- Small games and programs run in chat without access to your files or the network.
- On Android, PR3 finishes its reply when you switch apps.

## How to try PR3

This note covers version 0.1.1 on `main` as of December 26, 2026. There's no packaged release yet. You can [build PR3 from source](https://github.com/PooyaEimandar/PR3#quick-start) or sign in to GitHub to [download a development build](https://github.com/PooyaEimandar/PR3/actions/workflows/app.yml?query=branch%3Amain).

Next, I'll test calls and the Android changes on real phones. Then I'll add optional skills, starting with programming. My first project with PR3 will be a small 2D game.
