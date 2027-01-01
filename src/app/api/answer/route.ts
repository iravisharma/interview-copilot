import { NextResponse } from "next/server";

type ProviderConfig = {
  name: string;
  url: string;
  key?: string;
  model: string;
};

function getProviders(): ProviderConfig[] {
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

async function callProvider(
  p: ProviderConfig,
  question: string,
  context: string
) {
  const start = Date.now();
  const res = await fetch(p.url, {
    method: "POST",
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
        { role: "user", content: `Context: ${context}\nQuestion: ${question}` },
      ],
      temperature: 0.3,
      max_tokens: 500,
    }),
  });

  if (!res.ok) {
    throw new Error(`${p.name} HTTP ${res.status}`);
  }

  const data = await res.json();
  return {
    provider: p.name,
    model: p.model,
    latencyMs: Date.now() - start,
    answer: data.choices?.[0]?.message?.content || "",
  };
}

export async function POST(req: Request) {
  const { question, context = "", compare = false } = await req.json();
  const providers = getProviders().filter((p) => p.url && p.key);

  if (providers.length === 0) {
    return NextResponse.json(
      { error: "No API keys configured." },
      { status: 500 }
    );
  }

  if (compare) {
    const settled = await Promise.allSettled(
      providers.map((p) => callProvider(p, question, context))
    );

    const results = settled.map((item, idx) =>
      item.status === "fulfilled"
        ? { ok: true, ...item.value }
        : {
            ok: false,
            provider: providers[idx].name,
            error: String(item.reason),
          }
    );

    return NextResponse.json({ mode: "compare", results });
  }

  for (const p of providers) {
    try {
      const result = await callProvider(p, question, context);
      return NextResponse.json({ mode: "failover", ...result });
    } catch (err) {
      console.warn(`${p.name} failed, trying next...`, err);
    }
  }

  return NextResponse.json(
    { error: "All free providers reached their limit or failed." },
    { status: 429 }
  );
}