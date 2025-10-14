// backend/index.js  (usa ESM — package.json debe tener "type": "module")
import express from "express";
import cors from "cors";
import bodyParser from "body-parser";
import dotenv from "dotenv";
import fetch from "node-fetch"; // ya instalado en tus deps

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.GOOGLE_API_KEY;
const MODEL = process.env.GOOGLE_MODEL || "gemini-2.5-flash";

if (!API_KEY) {
    console.error("Falta GOOGLE_API_KEY en .env");
    process.exit(1);
}

app.use(cors({ origin: "http://localhost:4200" }));
app.use(bodyParser.json());

// healthcheck
app.get("/api/health", (req, res) => {
    res.json({ ok: true, ts: Date.now(), model: MODEL });
});

/**
 * Extrae el texto generado de las posibles formas en que la API REST devuelve
 * la respuesta. Intentamos varias rutas (candidates, output_text, text, etc.)
 */
function extractGeneratedText(respJson) {
    if (typeof respJson.text === "string" && respJson.text.trim()) return respJson.text;
    if (typeof respJson.output_text === "string" && respJson.output_text.trim()) return respJson.output_text;

    if (Array.isArray(respJson.candidates) && respJson.candidates.length) {
        const cand = respJson.candidates[0];
        if (cand && cand.content) {
            if (Array.isArray(cand.content)) {
                for (const c of cand.content) {
                    if (c.parts && Array.isArray(c.parts)) {
                        const textParts = c.parts.map(p => (typeof p.text === "string" ? p.text : "")).filter(Boolean);
                        if (textParts.length) return textParts.join("\n");
                    }
                    if (typeof c.text === "string" && c.text.trim()) return c.text;
                }
            } else {
                if (cand.content.parts && Array.isArray(cand.content.parts)) {
                    const textParts = cand.content.parts.map(p => (typeof p.text === "string" ? p.text : "")).filter(Boolean);
                    if (textParts.length) return textParts.join("\n");
                }
                if (typeof cand.content.text === "string" && cand.content.text.trim()) return cand.content.text;
            }
        }
        if (typeof cand.output === "string" && cand.output.trim()) return cand.output;
        if (typeof cand.text === "string" && cand.text.trim()) return cand.text;
    }

    const jsonStr = JSON.stringify(respJson);
    const match = jsonStr.match(/"generated_text"\s*:\s*"([^"]{20,})"/);
    if (match && match[1]) return match[1];

    return null;
}

/** POST /generate
 * Body esperado: { topic: string, count: number }
 */
app.post("/generate", async (req, res) => {
    const { topic, count } = req.body ?? {};

    if (!topic || !count) {
        return res.status(400).json({ ok: false, error: "Faltan parámetros (topic, count)" });
    }

    // Prompt solo Multiple Choice
    const prompt = `
Genera exactamente ${count} preguntas de tipo Multiple Choice sobre el tema "${topic}".
- Cada pregunta debe tener 4 opciones.
- Solo preguntas Multiple Choice (NO true/false, NO preguntas abiertas, NO completar espacios).
- Devuelve un JSON con este formato EXACTO:
[
  {
    "id": 1,
    "question": "Texto de la pregunta",
    "options": ["Opción A", "Opción B", "Opción C", "Opción D"],
    "answer": "Opción correcta"
  }
]
Asegúrate de que cada pregunta tenga 4 opciones y una respuesta correcta clara.
`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;
    const body = {
        contents: [
            {
                role: "user",
                parts: [{ text: prompt }]
            }
        ],
        generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json"
        }
    };

    try {
        const r = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-goog-api-key": API_KEY
            },
            body: JSON.stringify(body)
        });

        if (!r.ok) {
            const text = await r.text();
            console.error("Error REST Gemini:", r.status, text);
            return res.status(500).json({ ok: false, error: `Error desde Gemini API: ${r.status}`, detail: text });
        }

        const respJson = await r.json();
        const generated = extractGeneratedText(respJson);
        if (!generated) {
            console.error("No se pudo extraer texto de la respuesta Gemini:", JSON.stringify(respJson).slice(0, 1000));
            return res.status(500).json({ ok: false, error: "No se pudo extraer el texto generado de Gemini", raw: respJson });
        }

        try {
            const parsed = JSON.parse(generated);
            return res.json({ ok: true, data: parsed, raw: respJson });
        } catch (e) {
            console.error("Error parseando JSON devuelto por Gemini:", e);
            return res.status(500).json({ ok: false, error: "Respuesta no es JSON válido", text: generated, raw: respJson });
        }

    } catch (err) {
        console.error("Error en request a Gemini (fetch):", err);
        return res.status(500).json({ ok: false, error: err.message || "Error interno" });
    }
});

app.listen(PORT, () => {
    console.log(`Backend corriendo en http://localhost:${PORT}`);
});
