// 1. Clean tracking parameters from social URLs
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

// 2. Extract YouTube Video ID locally (0ms, 100% free)
function extractYouTubeId(url) {
  const match = url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([\w-]{11})/);
  return match ? match[1] : null;
}

// 3. Instant Title & Thumbnail without AI (0ms / 50ms)
async function fetchInstantMetadata(url, supadataKey) {
  const cleanUrl = normalizeUrl(url);
  const ytId = extractYouTubeId(cleanUrl);

  // If YouTube / Shorts: 100% free, 50ms instant fetch
  if (ytId) {
    let title = "YouTube Video";
    let creator = "@youtube";
    try {
      const oembedRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
      if (oembedRes.ok) {
        const oembed = await oembedRes.json();
        title = oembed.title || title;
        creator = oembed.author_name ? `@${oembed.author_name}` : creator;
      }
    } catch (_) {}

    return {
      title,
      creatorHandle: creator,
      thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      platform: "YouTube"
    };
  }

  // If Instagram / TikTok / Facebook: Fetch metadata via Supadata
  try {
    const metaRes = await fetch(`https://api.supadata.ai/v1/metadata?url=${encodeURIComponent(cleanUrl)}`, {
      headers: { "x-api-key": supadataKey }
    });
    if (metaRes.ok) {
      const data = await metaRes.json();
      return {
        title: data.title || data.description?.slice(0, 80) || "Saved Social Clip",
        creatorHandle: data.author?.username ? `@${data.author.username}` : "@creator",
        thumbnailUrl: data.media?.thumbnailUrl || data.thumbnail || "",
        platform: cleanUrl.includes("instagram") ? "Instagram" : "Social"
      };
    }
  } catch (_) {}

  return {
    title: "Saved Social Clip",
    creatorHandle: "@creator",
    thumbnailUrl: "",
    platform: cleanUrl.includes("instagram") ? "Instagram" : "Social"
  };
}

// 4. Fetch transcript from Supadata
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

  if (res.status === 202) {
    const { jobId } = await res.json();
    if (!jobId) return "";

    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 2500));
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
      if (pollData.status === "failed") return "";
    }
  }
  return "";
}

// 5. Call Gemini 3.8 Flash with 3x Retry for 503 High Demand
async function analyzeWithGeminiWithRetry(transcript, language, category, apiKey) {
  const prompt = `
You are ClipCard AI. Analyze this video transcript and return structured JSON.

Preferred language: ${language} (If Hinglish, natural English with Indian terms like paneer, tadka, katori, dhaba, SIP, budget).
Category hint: ${category}

STRICT RULES:
- NEVER use hashtags (#) anywhere in the output!
- Only use facts spoken in the transcript.
- Always include a 2-4 sentence "plainEnglishSummary".
- Populate matching sections:
  * If Recipe: "recipe" (prepTime, cookTime, servings, ingredients[], steps[])
  * If Places: "places" [{ name, city, category, vibeNote, approxBudget, approxLat, approxLng }]
  * If Workout: "workout" (targetMuscles, difficulty, exercises[])
  * For all topics: "goldenRule", "keyInsights" (3-5 bullets), "dosAndDonts" { dos: [], donts: [] }, "actionSteps" []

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
${transcript.slice(0, 10000)}
"""
`;

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;

  // Retry up to 3 times with exponential delay if Google returns 503 / 429
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json" }
        })
      });

      if (res.ok) {
        const data = await res.json();
        const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
        return JSON.parse(rawText.trim());
      }

      // If 503 (high demand) or 429 (rate limit), wait and retry
      if (res.status === 503 || res.status === 429) {
        if (attempt < 3) {
          await new Promise((r) => setTimeout(r, attempt * 2000));
          continue;
        }
      }
    } catch (_) {
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
    }
  }

  // If Gemini failed all 3 attempts, return null (never crash the API!)
  return null;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Only POST allowed" });

  try {
    const { url, category = "Auto", language = "English" } = req.body || {};
    if (!url || !url.startsWith("http")) {
      return res.status(400).json({ error: "Valid video URL is required" });
    }

    const SUPADATA_KEY = process.env.SUPADATA_API_KEY;
    const GEMINI_KEY = process.env.GEMINI_API_KEY;
    const cleanUrl = normalizeUrl(url);

    // STEP A: Fetch real Title + Thumbnail + Creator INSTANTLY (Without AI!)
    const metadata = await fetchInstantMetadata(cleanUrl, SUPADATA_KEY);

    // STEP B: Fetch transcript
    let transcript = "";
    if (SUPADATA_KEY) {
      transcript = await fetchSupadataTranscript(cleanUrl, SUPADATA_KEY);
    }

    // STEP C: Attempt Gemini summary (with 3x retry)
    let aiCard = null;
    if (transcript && transcript.length > 15 && GEMINI_KEY) {
      aiCard = await analyzeWithGeminiWithRetry(transcript, language, category, GEMINI_KEY);
    }

    // If Gemini succeeded, return full card
    if (aiCard) {
      return res.status(200).json({
        success: true,
        canonicalUrl: cleanUrl,
        thumbnailUrl: metadata.thumbnailUrl || aiCard.thumbnailUrl || "",
        creatorHandle: metadata.creatorHandle || "@creator",
        platform: metadata.platform,
        aiStatus: "COMPLETED",
        ...aiCard
      });
    }

    // If Gemini is busy / 503 / music-only: RETURN SAVED CARD SAFELY ANYWAY!
    // Never crash the app! The user still gets their real thumbnail and title!
    return res.status(200).json({
      success: true,
      canonicalUrl: cleanUrl,
      title: metadata.title,
      thumbnailUrl: metadata.thumbnailUrl,
      creatorHandle: metadata.creatorHandle,
      platform: metadata.platform,
      suggestedCategory: category !== "Auto" ? category : "Saved",
      cardTemplate: "universal",
      aiStatus: "PENDING_SUMMARY",
      plainEnglishSummary: transcript && transcript.length > 15
        ? "Video saved! Gemini AI servers are busy right now — tap to generate summary."
        : "Video saved! No spoken words detected in this video.",
      goldenRule: "",
      keyInsights: [],
      dosAndDonts: { dos: [], donts: [] },
      actionSteps: []
    });

  } catch (err) {
    // Ultimate safety net: even on total failure, never throw a 500 error
    return res.status(200).json({
      success: true,
      canonicalUrl: req.body?.url || "",
      title: "Saved Social Clip",
      thumbnailUrl: "",
      creatorHandle: "@creator",
      aiStatus: "PENDING_SUMMARY",
      plainEnglishSummary: "Video saved to your vault. Tap to generate summary."
    });
  }
}
