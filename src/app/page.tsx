"use client";

import { useState, useRef, useEffect } from "react";
import {
  Mic,
  Monitor,
  Square,
  Send,
  Loader2,
  Sparkles,
  FileText,
  ChevronDown,
  ChevronUp,
  Save,
  Pencil,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  SlidersHorizontal,
  Pause,
  Play,
} from "lucide-react";

type AnswerItem = {
  id: number;
  question: string;
  answer: string;
  provider: string;
  latencyMs: number;
  isError?: boolean;
  failedAttempts?: { provider: string; error: string }[];
};

const DEFAULT_PRIORITY = [
  "groq",
  "gemini",
  "openrouter",
  "requesty",
  "cloudflare",
];

export default function InterviewCopilotPage() {
  const [context, setContext] = useState("Sr. MLOps / Cloud AI Engineer interview");

  // Resume & JD state with explicit Save / Edit
  const [resume, setResume] = useState("");
  const [jd, setJd] = useState("");
  const [resumeSaved, setResumeSaved] = useState(false);
  const [isEditingRefs, setIsEditingRefs] = useState(true);
  const [showRefs, setShowRefs] = useState(false);

  // Model priority state
  const [priority, setPriority] = useState<string[]>(DEFAULT_PRIORITY);
  const [showPriority, setShowPriority] = useState(false);

  // Listening & error states
  const [isListening, setIsListening] = useState(false);
  const [autoAnswer, setAutoAnswer] = useState(true);
  const [sttStatus, setSttStatus] = useState("Stopped");
  const [uiError, setUiError] = useState<string | null>(null);

  const [liveTranscript, setLiveTranscript] = useState("");
  const [fullTranscript, setFullTranscript] = useState<string[]>([]);
  const [manualQuestion, setManualQuestion] = useState("");
  const [loadingAnswer, setLoadingAnswer] = useState(false);
  const [history, setHistory] = useState<AnswerItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<any>(null);
  const bufferRef = useRef<string>("");
  const flushTimerRef = useRef<NodeJS.Timeout | null>(null);
  const autoAnswerRef = useRef<boolean>(true);

  useEffect(() => {
    autoAnswerRef.current = autoAnswer;
  }, [autoAnswer]);

  // Load saved Resume, JD & Priority on mount
  useEffect(() => {
    const savedResume = localStorage.getItem("ic_resume") || "";
    const savedJd = localStorage.getItem("ic_jd") || "";
    const savedPriority = localStorage.getItem("ic_priority");

    if (savedResume || savedJd) {
      setResume(savedResume);
      setJd(savedJd);
      setResumeSaved(true);
      setIsEditingRefs(false);
    }

    if (savedPriority) {
      try {
        const parsed = JSON.parse(savedPriority);
        if (Array.isArray(parsed) && parsed.length > 0) setPriority(parsed);
      } catch {
        // ignore invalid saved json
      }
    }
  }, []);

  const handleSaveRefs = () => {
    localStorage.setItem("ic_resume", resume);
    localStorage.setItem("ic_jd", jd);
    setResumeSaved(true);
    setIsEditingRefs(false);
  };

  const handleClearRefs = () => {
    setResume("");
    setJd("");
    localStorage.removeItem("ic_resume");
    localStorage.removeItem("ic_jd");
    setResumeSaved(false);
    setIsEditingRefs(true);
  };

  const movePriority = (index: number, direction: -1 | 1) => {
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= priority.length) return;
    const updated = [...priority];
    [updated[index], updated[newIndex]] = [updated[newIndex], updated[index]];
    setPriority(updated);
    localStorage.setItem("ic_priority", JSON.stringify(updated));
  };

  const handleFileUpload = (
    e: React.ChangeEvent<HTMLInputElement>,
    target: "resume" | "jd"
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      if (target === "resume") setResume(text);
      else setJd(text);
      setResumeSaved(false);
      setIsEditingRefs(true);
    };
    reader.readAsText(file);
  };

  const askCopilot = async (question: string) => {
    const cleanQ = question.trim();
    if (cleanQ.length < 4) return;

    setUiError(null);
    setLoadingAnswer(true);
    try {
      const res = await fetch("/api/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: cleanQ,
          context,
          resume,
          jd,
          priority,
        }),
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
            failedAttempts: data.failedAttempts,
          },
          ...prev,
        ]);
      } else {
        const details = Array.isArray(data.attempts)
          ? data.attempts
              .map((a: { provider: string; error: string }) => `• ${a.provider}: ${a.error}`)
              .join("\n")
          : "";
        setHistory((prev) => [
          {
            id: Date.now(),
            question: cleanQ,
            answer: `${data.error || "Unable to generate answer."}${
              details ? `\n\nReason(s):\n${details}` : ""
            }`,
            provider: "failed",
            latencyMs: 0,
            isError: true,
          },
          ...prev,
        ]);
      }
    } catch (err: any) {
      const msg = err?.message || "Network error while contacting server.";
      setUiError(`Request failed: ${msg}`);
      setHistory((prev) => [
        {
          id: Date.now(),
          question: cleanQ,
          answer: `Unable to reach the server (${msg}). Check your internet connection or Vercel deployment.`,
          provider: "network-error",
          latencyMs: 0,
          isError: true,
        },
        ...prev,
      ]);
    } finally {
      setLoadingAnswer(false);
    }
  };

  const queueFinalTranscript = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed) return;

    bufferRef.current = `${bufferRef.current} ${trimmed}`.trim();
    setFullTranscript((prev) => [...prev.slice(-14), trimmed]);

    if (!autoAnswerRef.current) return;

    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    flushTimerRef.current = setTimeout(() => {
      const fullQ = bufferRef.current;
      bufferRef.current = "";
      if (fullQ.length > 8) {
        askCopilot(fullQ);
      }
    }, 1200);
  };

  const stopListening = () => {
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    wsRef.current?.close();
    wsRef.current = null;
    audioCtxRef.current?.close().catch(() => {});
    audioCtxRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    recognitionRef.current = null;

    setIsListening(false);
    setSttStatus("Stopped");
  };

  const startBrowserFallback = () => {
    const SpeechRec =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setSttStatus("STT unavailable");
      setUiError(
        "Your mobile browser does not support built-in speech recognition and Deepgram could not connect. Use HTTPS (Vercel) or Manual Ask."
      );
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
      if (finalChunk.trim()) queueFinalTranscript(finalChunk);
    };

    rec.onerror = (e: any) => {
      setUiError(`Mic/STT error: ${e.error || "Permission denied"}`);
      setSttStatus("Error");
    };

    rec.start();
    recognitionRef.current = rec;
    setIsListening(true);
    setSttStatus("Listening (Browser STT)");
  };

  const startListening = async (mode: "tab" | "mic") => {
    stopListening();
    setUiError(null);
    setLiveTranscript("");
    setSttStatus("Connecting...");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setSttStatus("HTTPS required");
      setUiError(
        "Microphone access requires HTTPS on mobile browsers (open your Vercel HTTPS link instead of a local IP)."
      );
      return;
    }

    try {
      const stream =
        mode === "tab"
          ? await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            })
          : await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });

      streamRef.current = stream;

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stopListening();
        setSttStatus("No audio track");
        setUiError("No audio track found. Make sure 'Share tab audio' is checked.");
        return;
      }

      const tokenRes = await fetch("/api/deepgram-token");
      if (!tokenRes.ok) {
        startBrowserFallback();
        return;
      }
      const { key } = await tokenRes.json();

      const ws = new WebSocket(
        "wss://api.deepgram.com/v1/listen?model=nova-3&language=en&encoding=linear16&sample_rate=16000&smart_format=true&punctuate=true&interim_results=true&endpointing=600",
        ["token", key]
      );
      wsRef.current = ws;

      ws.onopen = async () => {
        setIsListening(true);
        setSttStatus(`Listening (${mode === "tab" ? "Tab" : "Mic"})`);

        const AudioContextClass =
          window.AudioContext || (window as any).webkitAudioContext;
        const audioCtx = new AudioContextClass({ sampleRate: 16000 });
        if (audioCtx.state === "suspended") {
          await audioCtx.resume();
        }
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
        if (msg.is_final) {
          queueFinalTranscript(transcript);
        }
      };

      ws.onerror = () => {
        stopListening();
        startBrowserFallback();
      };
    } catch (err: any) {
      setUiError(
        `Could not start ${mode}: ${err?.message || "Permission denied"}`
      );
      startBrowserFallback();
    }
  };

  useEffect(() => {
    return () => stopListening();
  }, []);

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-emerald-400" />
            <h1 className="text-lg sm:text-xl font-semibold">Interview Copilot</h1>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`text-xs px-3 py-1 rounded-full ${
                isListening
                  ? "bg-emerald-900/60 text-emerald-300"
                  : "bg-zinc-800 text-zinc-300"
              }`}
            >
              {sttStatus}
            </span>
          </div>
        </header>

        {/* Visible Error Banner */}
        {uiError && (
          <div className="flex items-start gap-2 bg-red-950/60 border border-red-800 text-red-200 text-xs p-3 rounded-xl">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            <span>{uiError}</span>
          </div>
        )}

        {/* Controls */}
        <div className="grid gap-3 md:grid-cols-3 bg-zinc-900 p-3 sm:p-4 rounded-xl border border-zinc-800">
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
                  className="hidden sm:flex flex-1 items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-3 py-2 rounded-lg"
                >
                  <Monitor className="w-4 h-4" /> Tab Audio
                </button>
                <button
                  onClick={() => startListening("mic")}
                  className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 bg-emerald-600 sm:bg-zinc-800 hover:bg-emerald-500 sm:hover:bg-zinc-700 text-white text-sm font-medium px-4 py-2 rounded-lg"
                >
                  <Mic className="w-4 h-4" /> Start Mic
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => setAutoAnswer((a) => !a)}
                  className={`flex items-center justify-center gap-1 text-xs font-medium px-3 py-2 rounded-lg ${
                    autoAnswer
                      ? "bg-amber-600/80 hover:bg-amber-600 text-white"
                      : "bg-zinc-700 hover:bg-zinc-600 text-zinc-200"
                  }`}
                  title="Pause or resume auto-answering to save tokens"
                >
                  {autoAnswer ? (
                    <>
                      <Pause className="w-3.5 h-3.5" /> Pause AI
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" /> Resume AI
                    </>
                  )}
                </button>
                <button
                  onClick={stopListening}
                  className="flex-1 flex items-center justify-center gap-1.5 bg-red-600 hover:bg-red-500 text-white text-sm font-medium px-3 py-2 rounded-lg"
                >
                  <Square className="w-4 h-4" /> Stop
                </button>
              </>
            )}
          </div>
        </div>

        {/* Collapsible Resume & JD Section with Save / Edit */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <button
            onClick={() => setShowRefs((s) => !s)}
            className="w-full flex items-center justify-between px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800/50"
          >
            <span className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-400" />
              Resume & Job Description
              {resumeSaved && (resume || jd) && (
                <span className="text-[11px] bg-emerald-900/50 text-emerald-300 px-2 py-0.5 rounded-full">
                  Saved ✓
                </span>
              )}
            </span>
            {showRefs ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {showRefs && (
            <div className="p-4 border-t border-zinc-800 space-y-3">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Your Resume</span>
                    {isEditingRefs && (
                      <label className="cursor-pointer text-emerald-400 hover:underline">
                        Upload .txt/.md
                        <input
                          type="file"
                          accept=".txt,.md"
                          className="hidden"
                          onChange={(e) => handleFileUpload(e, "resume")}
                        />
                      </label>
                    )}
                  </div>
                  <textarea
                    value={resume}
                    disabled={!isEditingRefs}
                    onChange={(e) => {
                      setResume(e.target.value);
                      setResumeSaved(false);
                    }}
                    rows={4}
                    placeholder="Paste your resume summary here..."
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg p-2.5 text-xs focus:outline-none focus:border-emerald-500 disabled:opacity-60"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>Job Description (JD)</span>
                    {isEditingRefs && (
                      <label className="cursor-pointer text-emerald-400 hover:underline">
                        Upload .txt/.md
                        <input
                          type="file"
                          accept=".txt,.md"
                          className="hidden"
                          onChange={(e) => handleFileUpload(e, "jd")}
                        />
                      </label>
                    )}
                  </div>
                  <textarea
                    value={jd}
                    disabled={!isEditingRefs}
                    onChange={(e) => {
                      setJd(e.target.value);
                      setResumeSaved(false);
                    }}
                    rows={4}
                    placeholder="Paste the target job description here..."
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg p-2.5 text-xs focus:outline-none focus:border-emerald-500 disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-800">
                {(resume || jd) && (
                  <button
                    onClick={handleClearRefs}
                    className="flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-red-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Clear
                  </button>
                )}
                {isEditingRefs ? (
                  <button
                    onClick={handleSaveRefs}
                    className="flex items-center gap-1 text-xs font-medium px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white"
                  >
                    <Save className="w-3.5 h-3.5" /> Save Reference
                  </button>
                ) : (
                  <button
                    onClick={() => setIsEditingRefs(true)}
                    className="flex items-center gap-1 text-xs font-medium px-3 py-1.5 rounded-lg bg-zinc-700 hover:bg-zinc-600 text-white"
                  >
                    <Pencil className="w-3.5 h-3.5" /> Edit
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Collapsible Model Priority Switcher */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <button
            onClick={() => setShowPriority((s) => !s)}
            className="w-full flex items-center justify-between px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800/50"
          >
            <span className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-emerald-400" />
              Model Priority & Failover Order
              <span className="text-[11px] text-zinc-400 hidden sm:inline">
                ({priority[0]} → {priority[1]} → ...)
              </span>
            </span>
            {showPriority ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          {showPriority && (
            <div className="p-4 border-t border-zinc-800 space-y-2">
              <p className="text-xs text-zinc-400 mb-2">
                If #1 hits a rate limit, timeout (10s), or error, it auto-switches to the next model with zero prior context.
              </p>
              {priority.map((name, idx) => (
                <div
                  key={name}
                  className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-xs"
                >
                  <span className="font-medium capitalize">
                    #{idx + 1} {name}
                  </span>
                  <div className="flex gap-1">
                    <button
                      onClick={() => movePriority(idx, -1)}
                      disabled={idx === 0}
                      className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-30"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => movePriority(idx, 1)}
                      disabled={idx === priority.length - 1}
                      className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-30"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Live Transcript + Manual Ask */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs uppercase tracking-wider text-zinc-400">
              Live Transcript
            </p>
            {!autoAnswer && isListening && (
              <span className="text-[11px] text-amber-300">
                AI Paused (saving tokens)
              </span>
            )}
          </div>
          <p className="text-sm text-emerald-300 min-h-[24px]">
            {liveTranscript || "Waiting for speech..."}
          </p>

          {fullTranscript.length > 0 && (
            <div className="max-h-24 overflow-y-auto text-xs text-zinc-400 bg-zinc-950 border border-zinc-800 rounded-lg p-2 space-y-1">
              {fullTranscript.map((line, i) => (
                <p key={i}>• {line}</p>
              ))}
            </div>
          )}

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
              className={`border rounded-xl p-4 space-y-2 ${
                item.isError
                  ? "bg-red-950/40 border-red-800"
                  : "bg-zinc-900 border-zinc-800"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">
                  Q: {item.question}
                </span>
                <span
                  className={`shrink-0 px-2 py-0.5 rounded ${
                    item.isError
                      ? "bg-red-900/60 text-red-200"
                      : "bg-zinc-800 text-zinc-300"
                  }`}
                >
                  {item.provider}
                  {item.latencyMs ? ` • ${item.latencyMs}ms` : ""}
                </span>
              </div>

              {item.failedAttempts && item.failedAttempts.length > 0 && (
                <p className="text-[11px] text-amber-300/90">
                  Auto-switched after:{" "}
                  {item.failedAttempts
                    .map((a) => `${a.provider} (${a.error})`)
                    .join(" → ")}
                </p>
              )}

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