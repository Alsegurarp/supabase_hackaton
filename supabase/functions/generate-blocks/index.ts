// Supabase Edge Function: lenguaje natural -> bloques de AutomateTheGrid vía Claude API.
// La ANTHROPIC_API_KEY vive solo aquí (secret del proyecto), nunca en el cliente.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = "claude-haiku-5-5";
const RATE_LIMIT = 10; // peticiones
const RATE_WINDOW_MIN = 10; // minutos

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// ---- JSON Schema (structured outputs no admite esquemas recursivos -> 3 niveles explícitos) ----
const leaf = {
  type: "object",
  additionalProperties: false,
  required: ["type"],
  properties: { type: { type: "string", enum: ["move_forward", "turn_right", "turn_left"] } },
};
const SENSORS = ["wall_ahead", "wall_right", "wall_left", "free_ahead"];
function level(child: Record<string, unknown>) {
  const list = { type: "array", items: { anyOf: [leaf, child] } };
  return {
    anyOf: [
      leaf,
      { type: "object", additionalProperties: false, required: ["type", "count", "body"],
        properties: { type: { const: "repeat" }, count: { type: "integer", enum: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }, body: list } },
      { type: "object", additionalProperties: false, required: ["type", "body"],
        properties: { type: { const: "while_not_goal" }, body: list } },
      { type: "object", additionalProperties: false, required: ["type", "sensor", "then", "else"],
        properties: { type: { const: "if_wall" }, sensor: { type: "string", enum: SENSORS }, then: list, else: list } },
    ],
  };
}
// nivel más profundo: solo acciones
const depth3 = leaf;
const depth2 = level(depth3);
const depth1 = level(depth2);
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["explanation", "blocks"],
  properties: {
    explanation: { type: "string" },
    blocks: { type: "array", items: depth1 },
  },
};

const SYSTEM = `Traduces instrucciones en lenguaje natural (normalmente español) a un programa de bloques para "AutomateTheGrid", un juego donde un bot recorre una cuadrícula hasta la meta.

Bloques disponibles:
- move_forward: avanza 1 casilla en la dirección actual (1 paso).
- turn_right / turn_left: gira 90° (1 paso).
- repeat {count 1-10, body}: repite el cuerpo N veces (0 pasos propios).
- while_not_goal {body}: repite el cuerpo hasta estar en la meta (0 pasos propios).
- if_wall {sensor, then, else}: sensor = wall_ahead | wall_right | wall_left | free_ahead (0 pasos propios).

Reglas del juego que importan:
- Chocar con una pared o el borde = Game Over inmediato. Antes de move_forward en código genérico, protégelo con un sensor.
- Hay un presupuesto de 2×M acciones (M = pasos óptimos). Exceder = Game Over. Prefiere programas cortos y eficientes.
- Un while_not_goal cuyo cuerpo puede no ejecutar ninguna acción es un bucle infinito: evítalo.
- Máximo 3 niveles de anidación.

Sigue la intención del usuario. Si recibes el mapa del nivel, úsalo para que el programa realmente llegue a la meta sin chocar y dentro del presupuesto; si la instrucción del usuario chocaría, ajústala lo mínimo y dilo en "explanation".
"explanation" es una frase breve en español para el jugador.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    // 1. Auth
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Missing authorization header" }, 401);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } = await sb.auth.getUser();
    if (authError || !user) return json({ error: "Unauthorized user" }, 401);

    // 2. Input
    const { userPrompt, levelInfo } = await req.json().catch(() => ({}));
    if (typeof userPrompt !== "string" || !userPrompt.trim()) return json({ error: "Prompt is required" }, 400);
    if (userPrompt.length > 500) return json({ error: "Prompt demasiado largo (máx. 500 caracteres)" }, 400);

    // 3. Rate limit (por usuario, vía RLS)
    const since = new Date(Date.now() - RATE_WINDOW_MIN * 60_000).toISOString();
    const { count } = await sb.from("ai_requests").select("id", { count: "exact", head: true })
      .eq("user_id", user.id).gte("created_at", since);
    if ((count ?? 0) >= RATE_LIMIT) {
      return json({ error: `Límite alcanzado: ${RATE_LIMIT} generaciones cada ${RATE_WINDOW_MIN} min.` }, 429);
    }
    await sb.from("ai_requests").insert({ user_id: user.id });

    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) return json({ error: "ANTHROPIC_API_KEY no está configurada" }, 500);
    const anthropic = new Anthropic({ apiKey });

    // 4. Contexto del nivel
    const DIRS = ["Norte", "Este", "Sur", "Oeste"];
    let levelText = "Sin información del nivel.";
    if (levelInfo && Array.isArray(levelInfo.grid)) {
      const grid = levelInfo.grid.slice(0, 12).map((r: unknown) => String(r).slice(0, 12)).join("\n");
      levelText = `Nivel ${Number(levelInfo.id) || "?"}: "${String(levelInfo.name ?? "").slice(0, 60)}"
Mapa (S=inicio, G=meta, #=pared, .=suelo; fila 0 arriba, Norte = arriba):
${grid}
El bot empieza en S mirando al ${DIRS[Number(levelInfo.dir) || 0] ?? "Este"}.
Pasos óptimos M=${Number(levelInfo.M) || "?"}, presupuesto máximo ${2 * (Number(levelInfo.M) || 0)} acciones.`;
    }

    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{
        role: "user",
        content: `${levelText}\n\n<instruccion_usuario>\n${userPrompt.trim()}\n</instruccion_usuario>`,
      }],
      output_config: { format: { type: "json_schema", schema: SCHEMA } },
    } as Anthropic.MessageCreateParamsNonStreaming);

    if (response.stop_reason === "refusal") return json({ error: "La IA rechazó esta instrucción." }, 422);
    if (response.stop_reason === "max_tokens") return json({ error: "Respuesta demasiado larga, simplifica la instrucción." }, 422);

    const text = response.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return json({ error: "Respuesta vacía de la IA" }, 502);
    return json(JSON.parse(text.text));
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return json({ error: "La IA está saturada, intenta en unos segundos." }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "ANTHROPIC_API_KEY inválida" }, 500);
    if (err instanceof Anthropic.APIError) return json({ error: `Claude API: ${err.message}` }, 502);
    console.error(err);
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
