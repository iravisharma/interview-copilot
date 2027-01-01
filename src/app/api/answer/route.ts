import { NextResponse } from "next/server";

type ProviderConfig = {
  name: string;
  url: string;
  key?: string;
  model: string;
};

function getAllProviders(): ProviderConfig[] {
  const cfAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;

  return [
    {
      name: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: process.env.GROQ_API_KEY,
      model: "openai/gpt-oss-20b",
    },
    {
      name: "gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key: process.env.GEMINI_API_KEY,
      model: "gemini-3.5-flash-lite",
    },
    {
      name: "openrouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: process.env.OPENROUTER_API_KEY,
      model: "openrouter/free",
    },
    {
      name: "requesty",
      url: "https://router.requesty.ai/v1/chat/completions",
      key: process.env.REQUESTY_API_KEY,
      model: "nemotron-3.5-lightning-30b-a3b",
    },
    {
      name: "cloudflare",
      url: cfAccountId
        ? `https://api.cloudflare.com/client/v4/accounts/${cfAccountId}/ai/v1/chat/completions`
        : "",
      key: process.env.CLOUDFLARE_API_TOKEN,
      model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    },
  ];
}

function formatHttpError(status: number, bodyText: string): string {
  if (status === 429) return "HTTP 429 (Rate limit / Quota exceeded)";
  if (status === 402) return "HTTP 402 (Credits exhausted / Payment required)";
  if (status === 401 || status === 403) return `HTTP ${status} (Invalid or unauthorized API key)`;
  if (status === 410) return "HTTP 410 (Model deprecated/removed)";
  if (status >= 500) return `HTTP ${status} (Provider server error)`;
  return `HTTP ${status}${bodyText ? ` - ${bodyText.slice(0, 80)}` : ""}`;
}

async function callProvider(
  p: ProviderConfig,
  question: string,
  context: string,
  timeoutMs = 10000
) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(p.url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${p.key}`,
        ...(p.name === "openrouter"
          ? {
              "HTTP-Referer": process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000",
              "X-Title": "Interview Copilot",
            }
          : {}),
      },
      body: JSON.stringify({
        model: p.model,
        messages: [
          {
            role: "system",
            content:
              "You are a live interview copilot. Give crisp, direct answers in 4-5 short bullet points. Avoid markdown tables and filler intros.",
          },
          { role: "user", content: `Context:\n${context}\n\nQuestion: ${question}` },
        ],
        temperature: 0.3,
        max_tokens: 500,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(formatHttpError(res.status, errText));
    }

    const data = await res.json();
    const answer = data.choices?.[0]?.message?.content?.trim() || "";
    if (!answer) {
      throw new Error("Empty response returned by model");
    }

    return {
      provider: p.name,
      model: p.model,
      latencyMs: Date.now() - start,
      answer,
    };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new Error(`Timed out after ${timeoutMs / 1000}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function POST(req: Request) {
  const {
    question,
    context = "",
    resume = "",
    jd = "",
    priority,
    compare = false,
  } = await req.json();

  const allConfigured = getAllProviders().filter((p) => p.url && p.key);

  if (allConfigured.length === 0) {
    return NextResponse.json(
      {
        error: "No API keys configured on the server.",
        attempts: [],
      },
      { status: 500 }
    );
  }

  // Apply custom UI priority order if provided
  let providers = allConfigured;
  if (Array.isArray(priority) && priority.length > 0) {
    providers = [
      ...priority
        .map((name: string) => allConfigured.find((p) => p.name === name))
        .filter((p): p is ProviderConfig => Boolean(p)),
      ...allConfigured.filter((p) => !priority.includes(p.name)),
    ];
  }

  // Keep context clean and independent (no prior conversation history sent)
  const enrichedContext = [
    context ? `Role/Context: ${context}` : "",
    jd ? `Job Description (summary): ${jd.slice(0, 1800)}` : "",
    resume ? `Candidate Resume (summary): ${resume.slice(0, 2200)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  if (compare) {
    const settled = await Promise.allSettled(
      providers.map((p) => callProvider(p, question, enrichedContext))
    );
    const results = settled.map((item, idx) =>
      item.status === "fulfilled"
        ? { ok: true, ...item.value }
        : {
            ok: false,
            provider: providers[idx].name,
            error: String(item.reason?.message || item.reason),
          }
    );
    return NextResponse.json({ mode: "compare", results });
  }

  const attempts: { provider: string; error: string }[] = [];

  for (const p of providers) {
    try {
      const result = await callProvider(p, question, enrichedContext);
      return NextResponse.json({
        mode: "failover",
        ...result,
        failedAttempts: attempts, // Tells UI if it had to auto-switch
      });
    } catch (err: any) {
      const reason = err?.message || String(err);
      attempts.push({ provider: p.name, error: reason });
      console.warn(`${p.name} failed (${reason}), switching to next...`);
    }
  }

  return NextResponse.json(
    {
      error: "Unable to answer right now — all configured models failed or hit limits.",
      attempts,
    },
    { status: 503 }
  );
}