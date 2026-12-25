# BolBhai — an autonomous interactive AI agent

BolBhai is an autonomous interactive AI agent platform built on **MERN (MongoDB, Express, React 19, Node.js)** in pure **JavaScript / JSX**.

It sees your screen, listens to your voice and gets things done, in your browser and on your own devices.

**Live app:** https://bolbhai-app.onrender.com (the first load can take about a minute)

## What it does

- **Chat** by text or voice, with web search, files and pictures.
- **Karjak Live**: share your screen or camera, and BolBhai shows you what to press or does it for you.
- **Your devices**: it works on your Windows PC, Mac, Linux computer, Android phone or Chromebook, on an iPhone through your Mac, or on a private cloud computer. It asks before sensitive steps, and you can stop it at any time.
- **Create and automate**: apps, charts and documents, and tasks that run on a schedule.
- **Free AI models for everyone.** Adding your own AI key is optional.

To connect a device, open **Karjak Live → My Computer → My own computers → Connect a device** and follow the steps shown there.

## Run it yourself

```bash
npm install
npm run dev
```

Then open http://localhost:5173. `npm test` runs the tests.

For a server, use `npm run build` and `npm start`, and set `MONGODB_URI`, `GEMINI_API_KEY` and `BREVO_API_KEY` (a free [Brevo](https://www.brevo.com) key; every sign-in needs a code by email). `OPENROUTER_API_KEY` and `KILO_API_KEY` (more free AI requests) are optional, and so are the [cloud computers](docs/cloud-computers.md). [Google's terms](https://aistudio.google.com/docs/terms) do not allow the free Gemini key for users under 18 or in the EEA, Switzerland or the United Kingdom.
