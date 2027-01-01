import { NextResponse } from "next/server";

export async function GET() {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) {
    return NextResponse.json(
      { error: "DEEPGRAM_API_KEY not configured" },
      { status: 500 }
    );
  }

  // MVP ke liye direct key return kar rahe hain.
  // Production mein Deepgram /v1/projects/{id}/keys se short-lived temporary key generate karein.
  return NextResponse.json({ key });
}