import type { FileEntry } from './types'

export interface Template {
  id: string
  name: string
  description: string
  files: Record<string, string>
}

const agentsMd = (what: string) => `# Project rules

${what}

- Keep changes small and focused.
- Prefer plain, readable code and keep the existing style.
- Do not add new dependencies unless they are needed.
`

export const TEMPLATES: Template[] = [
  {
    id: 'static',
    name: 'Static website',
    description: 'HTML, CSS and JavaScript. Previews instantly, works in every browser.',
    files: {
      'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My site</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <main>
      <h1>Hello from CodePilot</h1>
      <p>Ask the assistant to change this page.</p>
      <button id="count">Clicked 0 times</button>
    </main>
    <script src="script.js"></script>
  </body>
</html>
`,
      'style.css': `body {
  font-family: system-ui, sans-serif;
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: #f4f4f5;
  color: #18181b;
}

main {
  text-align: center;
}

button {
  padding: 0.6rem 1.2rem;
  border: 0;
  border-radius: 0.5rem;
  background: #4f46e5;
  color: white;
  font-size: 1rem;
  cursor: pointer;
}
`,
      'script.js': `let count = 0
const button = document.getElementById('count')

button.addEventListener('click', () => {
  count += 1
  button.textContent = 'Clicked ' + count + (count === 1 ? ' time' : ' times')
})
`,
      'AGENTS.md': agentsMd('This is a static website made of index.html, style.css and script.js. No build step.'),
    },
  },
  {
    id: 'vite-react',
    name: 'Vite + React',
    description: 'React app run by Vite inside the browser terminal (desktop Chromium or Firefox).',
    files: {
      'package.json': `{
  "name": "my-app",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1"
  },
  "devDependencies": {
    "@vitejs/plugin-react": "^4.3.4",
    "vite": "^5.4.11"
  }
}
`,
      'vite.config.js': `import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({ plugins: [react()] })
`,
      'index.html': `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My app</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,
      'src/main.jsx': `import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import './index.css'

createRoot(document.getElementById('root')).render(<App />)
`,
      'src/App.jsx': `import { useState } from 'react'

export default function App() {
  const [count, setCount] = useState(0)
  return (
    <main>
      <h1>Hello from CodePilot</h1>
      <button onClick={() => setCount(count + 1)}>Clicked {count} times</button>
    </main>
  )
}
`,
      'src/index.css': `body {
  font-family: system-ui, sans-serif;
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
}
`,
      'AGENTS.md': agentsMd(
        'This is a Vite + React app (JavaScript). Run it with `npm install` then `npm run dev`. Build check: `npm run build`.',
      ),
    },
  },
  {
    id: 'node',
    name: 'Node script',
    description: 'A plain Node.js script run from the browser terminal.',
    files: {
      'package.json': `{
  "name": "my-script",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node index.js"
  }
}
`,
      'index.js': `console.log('Hello from CodePilot')
`,
      'AGENTS.md': agentsMd('This is a Node.js script using ES modules. Run it with `npm start`.'),
    },
  },
  {
    id: 'empty',
    name: 'Empty project',
    description: 'Start from nothing and let the assistant create the files.',
    files: { 'README.md': '# New project\n' },
  },
]

export function templateFiles(id: string): Record<string, FileEntry> {
  const template = TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0]
  return Object.fromEntries(Object.entries(template.files).map(([p, content]) => [p, { content }]))
}

export const AGENTS_TEMPLATE = agentsMd('Describe the project, how to run it, and any style rules here.')
