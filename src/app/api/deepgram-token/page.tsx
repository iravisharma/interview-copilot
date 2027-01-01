"use client";

import { useState, useRef, useEffect } from "react";
import { Mic, Monitor, Square, Send, Loader2, Sparkles } from "lucide-react";

type AnswerItem = {
  id: number;
  question: string;
  answer: string;
  provider: string;
  latencyMs: number;
};

export default function InterviewCopilotPage() {
  const [context, setContext] = useState("Sr. MLOps / Cloud AI Engineer interview");
  const [isListening, setIsListening] = useState(false);
  const [sttStatus, setSttStatus] = useState("Idle");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [manualQuestion, setManualQuestion] = useState("");
  const [loadingAnswer, setLoadingAnswer] = useState(false);
  const [history, setHistory] = useState<AnswerItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<any>(null);

  const askCopilot = async (question: string) => {
    const cleanQ = question.trim();
    if (!cleanQ) return;

    setLoadingAnswer(true);
    try {
      const res = await fetch("/api/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: cleanQ, context }),
      });
      const data = await res.json();

      if (res.ok) {
        setHistory((prev) => [
          {
            id: Date.now(),
            question: cleanQ,
            answer: data.answer,
            provider: data.provider,
            latencyMs: data.latencyMs,
          },
          ...prev,
        ]);
      } else {
        setHistory((prev) => [
          {
            id: Date.now(),
            question: cleanQ,
            answer: data.error || "Failed to get answer.",
            provider: "error",
            latencyMs: 0,
          },
          ...prev,
        ]);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingAnswer(false);
    }
  };

  const stopListening = () => {
    wsRef.current?.close();
    wsRef.current = null;
    audioCtxRef.current?.close();
    audioCtxRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    recognitionRef.current?.stop();
    recognitionRef.current = null;

    setIsListening(false);
    setSttStatus("Stopped");
  };

  // Fallback: Browser Web Speech API (Free & Unlimited)
  const startBrowserFallback = () => {
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setSttStatus("No STT available");
      return;
    }

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";

    rec.onresult = (event: any) => {
      let interim = "";
      let finalChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const text = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalChunk += text + " ";
        } else {
          interim += text;
        }
      }
      setLiveTranscript(interim || finalChunk);
      if (finalChunk.trim().length > 12) {
        askCopilot(finalChunk);
      }
    };

    rec.onerror = () => setSttStatus("Browser STT error");
    rec.start();
    recognitionRef.current = rec;
    setIsListening(true);
    setSttStatus("Listening (Browser Free STT)");
  };

  // Primary: Deepgram nova-3 Live WebSocket
  const startListening = async (mode: "tab" | "mic") => {
    stopListening();
    setLiveTranscript("");
    setSttStatus("Connecting...");

    try {
      const stream =
        mode === "tab"
          ? await navigator.mediaDevices.getDisplayMedia({
              video: true, // Chrome mein tab audio share karne ke liye video true zaroori hota hai
              audio: true,
            })
          : await navigator.mediaDevices.getUserMedia({ audio: true });

      streamRef.current = stream;

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stopListening();
        setSttStatus("No audio track found (share tab audio!)");
        return;
      }

      const tokenRes = await fetch("/api/deepgram-token");
      if (!tokenRes.ok) {
        startBrowserFallback();
        return;
      }
      const { key } = await tokenRes.json();

      const ws = new WebSocket(
        "wss://api.deepgram.com/v1/listen?model=nova-3&language=en&encoding=linear16&sample_rate=16000&endpointing=300",
        ["token", key]
      );
      wsRef.current = ws;

      ws.onopen = () => {
        setIsListening(true);
        setSttStatus(`Listening via Deepgram (${mode})`);

        const audioCtx = new AudioContext({ sampleRate: 16000 });
        audioCtxRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(
          new MediaStream(audioTracks)
        );
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);

        processor.onaudioprocess = (e) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const float32 = e.inputBuffer.getChannelData(0);
          const int16 = new Int16Array(float32.length);
          for (let i = 0; i < float32.length; i++) {
            const s = Math.max(-1, Math.min(1, float32[i]));
            int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }
          ws.send(int16.buffer);
        };

        source.connect(processor);
        processor.connect(audioCtx.destination);
      };

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        const transcript = msg.channel?.alternatives?.[0]?.transcript || "";
        if (!transcript) return;

        setLiveTranscript(transcript);
        if (msg.is_final && transcript.trim().length > 10) {
          askCopilot(transcript);
        }
      };

      ws.onerror = () => {
        stopListening();
        startBrowserFallback();
      };
    } catch (err) {
      console.warn("Deepgram/Capture failed, falling back:", err);
      startBrowserFallback();
    }
  };

  useEffect(() => {
    return () => stopListening();
  }, []);

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 pb-4">
          <div className="flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-emerald-400" />
            <h1 className="text-xl font-semibold">Interview Copilot</h1>
          </div>
          <span className="text-xs px-3 py-1 rounded-full bg-zinc-800 text-zinc-300">
            Status: {sttStatus}
          </span>
        </header>

        {/* Controls */}
        <div className="grid gap-4 md:grid-cols-3 bg-zinc-900 p-4 rounded-xl border border-zinc-800">
          <input
            type="text"
            value={context}
            onChange={(e) => setContext(e.target.value)}
            placeholder="Role / Context (e.g., Sr. MLOps, Sales...)"
            className="md:col-span-2 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
          />

          <div className="flex gap-2">
            {!isListening ? (
              <>
                <button
                  onClick={() => startListening("tab")}
                  className="flex-1 flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3 py-2 rounded-lg"
                >
                  <Monitor className="w-4 h-4" /> Tab Audio
                </button>
                <button
                  onClick={() => startListening("mic")}
                  className="flex items-center justify-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 text-sm px-3 py-2 rounded-lg"
                >
                  <Mic className="w-4 h-4" /> Mic
                </button>
              </>
            ) : (
              <button
                onClick={stopListening}
                className="w-full flex items-center justify-center gap-1.5 bg-red-600 hover:bg-red-500 text-white text-sm font-medium px-3 py-2 rounded-lg"
              >
                <Square className="w-4 h-4" /> Stop Listening
              </button>
            )}
          </div>
        </div>

        {/* Live Transcript + Manual Ask */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
          <p className="text-xs uppercase tracking-wider text-zinc-400">
            Live Transcript
          </p>
          <p className="text-sm text-emerald-300 min-h-[24px]">
            {liveTranscript || "Waiting for interviewer speech..."}
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              askCopilot(manualQuestion);
              setManualQuestion("");
            }}
            className="flex gap-2 pt-2 border-t border-zinc-800"
          >
            <input
              type="text"
              value={manualQuestion}
              onChange={(e) => setManualQuestion(e.target.value)}
              placeholder="Or type / paste a question manually..."
              className="flex-1 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-emerald-500"
            />
            <button
              type="submit"
              disabled={loadingAnswer}
              className="flex items-center gap-1.5 bg-zinc-100 text-zinc-950 hover:bg-zinc-200 text-sm font-medium px-4 py-2 rounded-lg disabled:opacity-50"
            >
              {loadingAnswer ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              Ask
            </button>
          </form>
        </div>

        {/* Answers Feed */}
        <div className="space-y-4">
          {history.map((item) => (
            <div
              key={item.id}
              className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">Q: {item.question}</span>
                <span className="shrink-0 bg-zinc-800 px-2 py-0.5 rounded">
                  {item.provider} • {item.latencyMs}ms
                </span>
              </div>
              <div className="text-sm text-zinc-100 whitespace-pre-wrap leading-relaxed pt-1">
                {item.answer}
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}