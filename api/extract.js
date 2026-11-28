// Clean tracking parameters from social URLs
function normalizeUrl(rawUrl) {
  try {
    const u = new URL(rawUrl.trim());
    const stripParams = [
      "igsh", "igshid", "si", "utm_source", "utm_medium",
      "utm_campaign", "utm_content", "fbclid", "feature", "t"
    ];
    stripParams.forEach((p) => u.searchParams.delete(p));
    u.hash = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return rawUrl.trim();
  }
}

// Fetch transcript from Supadata
async function fetchSupadataTranscript(videoUrl, apiKey) {
  const endpoint = `https://api.supadata.ai/v1/transcript?url=${encodeURIComponent(videoUrl)}&text=true&mode=auto`;
  
  const res = await fetch(endpoint, {
    method: "GET",
    headers: { "x-api-key": apiKey }
  });

  if (res.status === 200) {
    const data = await res.json();
    return typeof data.content === "string" 
      ? data.content 
      : Array.isArray(data.content) 
        ? data.content.map((c) => c.text).join(" ") 
        : "";
  }

  // If Supadata is processing audio asynchronously (HTTP 202)
  if (res.status === 202) {
    const { jobId } = await res.json();
    if (!jobId) throw new Error("Missing Supadata jobId");

    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const pollRes = await fetch(`https://api.supadata.ai/v1/transcript/${jobId}`, {
        headers: { "x-api-key": apiKey }
      });
      if (!pollRes.ok) continue;

      const pollData = await pollRes.json();
      if (pollData.status === "completed") {
        return typeof pollData.content === "string"
          ? pollData.content
          : Array.isArray(pollData.content)
            ? pollData.content.map((c) => c.text).join(" ")
            : "";
      }
      if (pollData.status === "failed") {
        throw new Error(pollData.error || "Transcription failed");
      }
    }
    throw new Error("Transcript processing timed out. Please try again.");
  }

  const errText = await res.text();
  throw new Error(`Supadata error (${res.status}): ${errText}`);
}

// Call Google Gemini 2.5 Flash via native REST API (Zero external npm libraries needed!)
async function analyzeWithGemini(transcript, language, category, apiKey) {
  const prompt = `
You are ClipCard AI, a social video action-card organizer.
Analyze this video transcript and return a structured JSON card.

Preferred language: ${language} (If Hinglish, use clean English mixed naturally with Indian terms like paneer, tadka, katori, dhaba, SIP, budget, etc.).
User category hint: ${category}

RULES:
- ONLY use facts actually spoken in the transcript. Never hallucinate fake ingredients, prices, or locations.
- Always include a 2-4 sentence "plainEnglishSummary" explaining what the video actually says.
- Provide topic-adaptive structured sections:
  * If Recipe: populate "recipe" (prepTime, cookTime, servings, ingredients[], steps[]).
  * If Places: populate "places" array (name, city, category, vibeNote, approxBudget, approxLat, approxLng).
  * If Workout: populate "workout" (targetMuscles, difficulty, exercises[]).
  * For ALL topics (Relationships, Finance, Career, Mindset, General): populate "goldenRule", "keyInsights" (3-6 bullets), "dosAndDonts" ({ dos: [], donts: [] }), and "actionSteps" ([]).

Return ONLY valid JSON matching this schema:
{
  "title": "string",
  "suggestedCategory": "string",
  "cardTemplate": "recipe | places | workout | universal",
  "plainEnglishSummary": "string",
  "goldenRule": "string",
  "keyInsights": ["string"],
  "dosAndDonts": { "dos": ["string"], "donts": ["string"] },
  "actionSteps": ["string"],
  "recipe": null,
  "places": [],
  "workout": null
}

TRANSCRIPT:
"""
${transcript.slice(0, 12000)}
"""
`;

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;
  
  const res = await fetch(geminiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json" }
    })
  });

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errorBody}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  return JSON.parse(rawText.trim());
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Only POST requests allowed" });
  }

  try {
    const { url, category = "Auto", language = "English" } = req.body || {};
    if (!url || !url.startsWith("http")) {
      return res.status(400).json({ error: "Valid video URL is required" });
    }

    const SUPADATA_KEY = process.env.SUPADATA_API_KEY;
    const GEMINI_KEY = process.env.GEMINI_API_KEY;

    if (!SUPADATA_KEY || !GEMINI_KEY) {
      return res.status(500).json({ error: "Server API keys not configured in Vercel" });
    }

    const cleanUrl = normalizeUrl(url);

    // 1. Fetch transcript from video
    const transcript = await fetchSupadataTranscript(cleanUrl, SUPADATA_KEY);
    if (!transcript || transcript.trim().length < 15) {
      return res.status(422).json({
        error: "No spoken audio found in this video (music-only). Try uploading a screenshot of on-screen text!"
      });
    }

    // 2. Extract structured card with Gemini
    const cardData = await analyzeWithGemini(transcript, language, category, GEMINI_KEY);

    return res.status(200).json({
      success: true,
      canonicalUrl: cleanUrl,
      ...cardData
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to process video" });
  }
}
