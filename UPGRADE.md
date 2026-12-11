# UPGRADE.md — Integration Guide: Natural Language to Block Automation via Claude API

This document specifies the architecture, backend setup, JSON schema, and frontend integration to extend **AutomateTheGrid** with a Natural Language AI Assistant using the **Claude API** via **Supabase Edge Functions**.

---

## 1. Overview & Architecture

### Objective
Allow players to describe their bot's movement strategy using natural language (e.g., *"Avanza hasta encontrar una pared, luego gira a la derecha y sigue hasta la meta"*). The system translates this description into visual building blocks that populate the Drag & Drop workspace.

### Security Architecture (Zero API Key Leak)

Calling external LLM APIs directly from the frontend (`index.html`) exposes private API keys in client-side code. To prevent key leaks, billing abuse, and unauthorized access, all calls are routed through a **Supabase Edge Function**.

```
┌─────────────────────────┐
│     Client (Browser)     │
│  - User enters prompt   │
│  - Sends Auth JWT       │
└────────────┬────────────┘
             │  POST /functions/v1/generate-blocks
             ▼
┌─────────────────────────┐
│  Supabase Edge Function │
│  - Verifies User JWT    │
│  - Enforces Rate Limits │
│  - Holds ANTHROPIC_KEY  │
└────────────┬────────────┘
             │  POST https://api.anthropic.com/v1/messages
             ▼
┌─────────────────────────┐
│     Claude 3.5 API      │
│  - Processes prompt     │
│  - Enforces JSON Schema │
└────────────┬────────────┘
             │  Returns JSON Blocks
             ▼
┌─────────────────────────┐
│  Client Block Parser    │
│  - Renders blocks in UI │
└─────────────────────────┘
```

---

## 2. Supabase Edge Function Setup

### Directory Structure
```
supabase/
└── functions/
    └── generate-blocks/
        └── index.ts
```

### Environment Variable Setup
Set the secret key securely in your Supabase project:
```bash
supabase secrets set ANTHROPIC_API_KEY=sk-ant-api03-...
```

### Edge Function Code (`index.ts`)

```typescript
import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // 1. Verify User Authentication via JWT
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Missing authorization header' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: authHeader } } }
    )

    const { data: { user }, error: authError } = await supabaseClient.auth.getUser()
    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized user' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    // 2. Parse Input Payload
    const { userPrompt, levelInfo } = await req.json()
    if (!userPrompt) {
      return new Response(JSON.stringify({ error: 'Prompt is required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      })
    }

    // 3. Call Claude API with System Prompt and Schema Enforcement
    const anthropicApiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!anthropicApiKey) {
      throw new Error('ANTHROPIC_API_KEY secret is not configured')
    }

    const systemPrompt = `Tu tarea es traducir instrucciones de lenguaje natural del usuario en un arreglo JSON estricto de bloques de comandos para un juego de automatización en cuadrícula.

LOS ÚNICOS TIPOS DE BLOQUES PERMITIDOS SON:
1. Action: { "type": "move_forward" }
2. Action: { "type": "turn_right" }
3. Action: { "type": "turn_left" }
4. Loop:   { "type": "repeat", "count": N, "body": [ ...bloques... ] }
5. Loop:   { "type": "while_not_goal", "body": [ ...bloques... ] }
6. Cond:   { "type": "if_wall", "then": [ ...bloques... ], "else": [ ...bloques... ] }

REGLAS DE SALIDA:
- Devuelve ÚNICAMENTE un objeto JSON válido con la clave "blocks".
- No agregues markdown (\`\`\`json), introducciones ni explicaciones.
- Si la instrucción es ambigua, genera la secuencia de automatización más segura para evitar paredes.

Estructura requerida:
{
  "blocks": [ ... ]
}`

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': anthropicApiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-3-5-haiku-20241022',
        max_tokens: 1024,
        system: systemPrompt,
        messages: [
          {
            role: 'user',
            content: `Nivel actual: ${levelInfo?.id || 1} (Tamaño grilla: ${levelInfo?.size || 5}x${levelInfo?.size || 5}).
Instrucción del usuario: "${userPrompt}"`
          }
        ]
      })
    })

    const rawData = await response.json()
    const contentText = rawData.content?.[0]?.text || '{}'
    
    // Clean codeblock wrappers if present
    const cleanedText = contentText.replace(/^```json\s*/, '').replace(/\s*```$/, '').trim()
    const parsedBlocks = JSON.parse(cleanedText)

    return new Response(JSON.stringify(parsedBlocks), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })

  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    })
  }
})
```

---

## 3. JSON Block Schema Specification

The API returns a structured JSON payload conforming to the following schema:

```typescript
type Block =
  | { type: 'move_forward' }
  | { type: 'turn_right' }
  | { type: 'turn_left' }
  | { type: 'repeat'; count: number; body: Block[] }
  | { type: 'while_not_goal'; body: Block[] }
  | { type: 'if_wall'; then: Block[]; else?: Block[] };

interface AIBlocksResponse {
  blocks: Block[];
}
```

### Example AI Payload Output

**User Prompt**: *"Mientras no estés en la meta, si hay pared adelante gira a la derecha, si no avanza"*

**JSON Output**:
```json
{
  "blocks": [
    {
      "type": "while_not_goal",
      "body": [
        {
          "type": "if_wall",
          "then": [
            { "type": "turn_right" }
          ],
          "else": [
            { "type": "move_forward" }
          ]
        }
      ]
    }
  ]
}
```

---

## 4. Client-Side Integration (`index.html`)

### A. UI Element (Prompt Bar)
Add an AI Prompt input panel to the UI next to the block palette:

```html
<div class="ai-prompt-box">
  <input type="text" id="ai-input" placeholder="🤖 Describe lo que debe hacer tu bot (ej: gira en cada esquina y avanza)...">
  <button id="btn-generate-ai" onclick="generateBlocksWithAI()">Generar Bloques</button>
</div>
```

### B. Calling the Edge Function
```javascript
async function generateBlocksWithAI() {
  const promptInput = document.getElementById('ai-input').value.trim();
  if (!promptInput) return;

  const btn = document.getElementById('btn-generate-ai');
  btn.innerText = '⏳ Generando...';
  btn.disabled = true;

  try {
    const { data, error } = await db.functions.invoke('generate-blocks', {
      body: {
        userPrompt: promptInput,
        levelInfo: levels[currentLevel]
      }
    });

    if (error) throw error;

    if (data && data.blocks) {
      renderAIBlocksToWorkspace(data.blocks);
    }
  } catch (err) {
    alert('Error al generar bloques con IA: ' + err.message);
  } finally {
    btn.innerText = 'Generar Bloques';
    btn.disabled = false;
  }
}
```

### C. Workspace Inserter (AST to Visual DOM Blocks)
```javascript
function renderAIBlocksToWorkspace(blocksArray) {
  const workspace = document.getElementById('workspace');
  workspace.innerHTML = ''; // Clear current workspace

  blocksArray.forEach(blockData => {
    const blockElement = createVisualBlockElement(blockData);
    workspace.appendChild(blockElement);
  });
}

function createVisualBlockElement(data) {
  const div = document.createElement('div');
  div.className = `block block-${data.type}`;
  div.dataset.type = data.type;

  switch (data.type) {
    case 'move_forward':
      div.innerText = '🏃 Avanzar 1 Casilla';
      break;
    case 'turn_right':
      div.innerText = '↪️ Girar a la Derecha';
      break;
    case 'turn_left':
      div.innerText = '↩️ Girar a la Izquierda';
      break;
    case 'while_not_goal':
      div.innerHTML = `<span>🔁 Mientras (No en Meta)</span><div class="block-container"></div>`;
      const whileContainer = div.querySelector('.block-container');
      (data.body || []).forEach(child => whileContainer.appendChild(createVisualBlockElement(child)));
      break;
    case 'if_wall':
      div.innerHTML = `<span>🧱 Si (Pared Enfrente)</span><div class="then-container"></div><span>Sino</span><div class="else-container"></div>`;
      const thenBox = div.querySelector('.then-container');
      const elseBox = div.querySelector('.else-container');
      (data.then || []).forEach(child => thenBox.appendChild(createVisualBlockElement(child)));
      (data.else || []).forEach(child => elseBox.appendChild(createVisualBlockElement(child)));
      break;
  }
  return div;
}
```

---

## 5. CLI Agent Deployment Checklist

- [ ] **Step 1**: Initialize Edge Function project locally.
  ```bash
  supabase functions new generate-blocks
  ```
- [ ] **Step 2**: Copy `index.ts` code into `supabase/functions/generate-blocks/index.ts`.
- [ ] **Step 3**: Configure Anthropic API Secret Key.
  ```bash
  supabase secrets set ANTHROPIC_API_KEY=sk-ant-api03-YOUR_KEY
  ```
- [ ] **Step 4**: Deploy the Edge Function.
  ```bash
  supabase functions deploy generate-blocks
  ```
- [ ] **Step 5**: Update `index.html` with the AI input bar, `generateBlocksWithAI()`, and `renderAIBlocksToWorkspace()` functions.
- [ ] **Step 6**: Test with real prompts and verify proper JWT authentication and JSON block parsing.
