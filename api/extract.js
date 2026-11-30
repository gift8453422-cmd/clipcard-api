// 1. Clean tracking parameters from URLs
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

// 2. Clean hashtags & HTML entities from titles
function cleanTitleText(str) {
  if (!str) return "";
  return str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/#\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 3. Detect Video Platform vs. Web Article
function detectPlatform(url) {
  const lower = url.toLowerCase();
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "YouTube";
  if (lower.includes("instagram.com")) return "Instagram";
  if (lower.includes("facebook.com") || lower.includes("fb.watch")) return "Facebook";
  if (lower.includes("tiktok.com")) return "TikTok";
  if (lower.includes("x.com") || lower.includes("twitter.com")) return "X";
  return "Article";
}

function extractYouTubeId(url) {
  const match = url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/))([\w-]{11})/);
  return match ? match[1] : null;
}

// 4. Extract Meta Tags (og:image, og:title, twitter:image) from HTML
function extractMetaTag(html, key) {
  const regex1 = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, "i");
  const regex2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${key}["']`, "i");
  const m = html.match(regex1) || html.match(regex2);
  return m ? m[1].trim() : "";
}

// 5. Fetch Web Article (Main Post Image + Title + Full Readable Text — ₹0 Supadata cost!)
async function fetchWebArticle(url) {
  const domain = (() => {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "Article"; }
  })();

  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml"
      }
    });

    if (!res.ok) {
      return { title: domain, creatorHandle: domain, thumbnailUrl: "", fullText: "" };
    }

    const html = await res.text();

    // Extract Main Post Image (og:image -> twitter:image)
    let rawImage =
      extractMetaTag(html, "og:image") ||
      extractMetaTag(html, "og:image:secure_url") ||
      extractMetaTag(html, "twitter:image") ||
      extractMetaTag(html, "twitter:image:src");

    let thumbnailUrl = "";
    if (rawImage) {
      try { thumbnailUrl = new URL(rawImage, url).toString(); } catch { thumbnailUrl = rawImage; }
    }

    // Extract Title & Site Name
    const titleTagMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const rawTitle = extractMetaTag(html, "og:title") || extractMetaTag(html, "twitter:title") || (titleTagMatch ? titleTagMatch[1] : domain);
    const siteName = extractMetaTag(html, "og:site_name") || domain;

    // Extract clean readable article body text
    const bodyMatch = html.match(/<article[\s\S]*?<\/article>/i) || html.match(/<main[\s\S]*?<\/main>/i) || html.match(/<body[\s\S]*?<\/body>/i);
    const rawBody = bodyMatch ? bodyMatch[0] : html;

    const cleanText = rawBody
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
      .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
      .replace(/<header[\s\S]*?<\/header>/gi, " ")
      .replace(/<\/(p|div|h1|h2|h3|h4|li|br)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n\n")
      .trim();

    return {
      title: cleanTitleText(rawTitle) || domain,
      creatorHandle: cleanTitleText(siteName) || domain,
      thumbnailUrl,
      fullText: cleanText.slice(0, 15000)
    };
  } catch {
    return { title: domain, creatorHandle: domain, thumbnailUrl: "", fullText: "" };
  }
}

// 6. Fetch Video Metadata (Title + Thumbnail + Creator + Caption)
async function fetchVideoMetadata(cleanUrl, platform, supadataKey) {
  const ytId = extractYouTubeId(cleanUrl);

  if (ytId) {
    let title = "YouTube Video";
    let creator = "@youtube";
    try {
      const oembedRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
      if (oembedRes.ok) {
        const oembed = await oembedRes.json();
        title = cleanTitleText(oembed.title) || title;
        creator = oembed.author_name ? `@${oembed.author_name}` : creator;
      }
    } catch (_) {}

    return {
      title,
      creatorHandle: creator,
      thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      caption: ""
    };
  }

  // Instagram / Facebook / TikTok / X via Supadata Metadata
  if (supadataKey) {
    try {
      const metaRes = await fetch(`https://api.supadata.ai/v1/metadata?url=${encodeURIComponent(cleanUrl)}`, {
        headers: { "x-api-key": supadataKey }
      });
      if (metaRes.ok) {
        const data = await metaRes.json();
        const rawTitle = data.title || (data.description ? data.description.split("\n")[0].slice(0, 85) : "");
        return {
          title: cleanTitleText(rawTitle) || `Saved ${platform} Clip`,
          creatorHandle: data.author?.username ? `@${data.author.username}` : (data.author?.displayName || `@${platform.toLowerCase()}`),
          thumbnailUrl: data.media?.thumbnailUrl || data.thumbnail || "",
          caption: data.description || ""
        };
      }
    } catch (_) {}
  }

  return {
    title: `Saved ${platform} Clip`,
    creatorHandle: `@${platform.toLowerCase()}`,
    thumbnailUrl: "",
    caption: ""
  };
}

// 7. Fetch Full Word-for-Word Video Transcript via Supadata (200 + 202 async polling)
async function fetchSupadataTranscript(videoUrl, apiKey) {
  if (!apiKey) return "";
  const endpoint = `https://api.supadata.ai/v1/transcript?url=${encodeURIComponent(videoUrl)}&text=true&mode=auto`;

  try {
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

      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, i < 3 ? 1500 : 2500));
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
  } catch (_) {}
  return "";
}

// 8. Analyze with Gemini 3.8 Flash (3x Retry for 503 High Demand)
async function analyzeWithGeminiWithRetry(sourceText, sourceType, language, category, apiKey) {
  const prompt = `
You are ClipCard AI. Analyze this ${sourceType} text and return structured JSON.

Preferred language: ${language} (If Hinglish, natural English with Indian terms like paneer, tadka, katori, dhaba, SIP, budget).
Category hint: ${category}

STRICT RULES:
- NEVER include hashtags (#) anywhere in the title or any field!
- ONLY use facts actually present in the text. Never hallucinate.
- Always write a crisp 2-4 sentence "plainEnglishSummary".
- Populate matching sections:
  * If Recipe: "recipe" (prepTime, cookTime, servings, ingredients[], steps[])
  * If Places: "places" [{ name, city, category, vibeNote, approxBudget, approxLat, approxLng }]
  * If Workout: "workout" (targetMuscles, difficulty, exercises[])
  * For ALL topics (including Articles, Relationships, Finance, Career, Mindset): "goldenRule", "keyInsights" (3-5 bullets), "dosAndDonts" { dos: [], donts: [] }, "actionSteps" [].

Return ONLY valid JSON:
{
  "title": "string (clean, NO # hashtags)",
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

SOURCE TEXT:
"""
${sourceText.slice(0, 12000)}
"""
`;

  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${apiKey}`;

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
        const parsed = JSON.parse(rawText.trim());
        if (parsed.title) parsed.title = cleanTitleText(parsed.title);
        return parsed;
      }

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
      return res.status(400).json({ error: "Valid URL is required" });
    }

    const SUPADATA_KEY = process.env.SUPADATA_API_KEY;
    const GEMINI_KEY = process.env.GEMINI_API_KEY;
    const cleanUrl = normalizeUrl(url);
    const platform = detectPlatform(cleanUrl);

    let title = "";
    let creatorHandle = "";
    let thumbnailUrl = "";
    let fullText = "";

    // BRANCH A: WEB ARTICLE / BLOG / NEWS (₹0 Supadata cost + Real Main Post Image!)
    if (platform === "Article") {
      const article = await fetchWebArticle(cleanUrl);
      title = article.title;
      creatorHandle = article.creatorHandle;
      thumbnailUrl = article.thumbnailUrl;
      fullText = article.fullText;
    } else {
      // BRANCH B: SOCIAL VIDEO (YouTube, Instagram Reels, Facebook, TikTok, X)
      const [meta, spokenTranscript] = await Promise.all([
        fetchVideoMetadata(cleanUrl, platform, SUPADATA_KEY),
        fetchSupadataTranscript(cleanUrl, SUPADATA_KEY)
      ]);
      title = meta.title;
      creatorHandle = meta.creatorHandle;
      thumbnailUrl = meta.thumbnailUrl;
      // Use full word-for-word transcript; if music-only Reel, fall back to caption!
      fullText = (spokenTranscript && spokenTranscript.trim().length > 15)
        ? spokenTranscript.trim()
        : (meta.caption ? meta.caption.trim() : "");
    }

    // Attempt Gemini 3.8 Flash Summary (with 3x retry)
    let aiCard = null;
    if (fullText && fullText.length > 20 && GEMINI_KEY) {
      aiCard = await analyzeWithGeminiWithRetry(
        fullText,
        platform === "Article" ? "web article" : "video transcript",
        language,
        category,
        GEMINI_KEY
      );
    }

    if (aiCard) {
      return res.status(200).json({
        success: true,
        canonicalUrl: cleanUrl,
        thumbnailUrl: thumbnailUrl || aiCard.thumbnailUrl || "",
        creatorHandle,
        platform,
        rawTranscript: fullText,
        aiStatus: "COMPLETED",
        ...aiCard,
        title: cleanTitleText(aiCard.title || title)
      });
    }

    // Safe Fallback (if Gemini 503 or private/music-only video): NEVER crash the app!
    return res.status(200).json({
      success: true,
      canonicalUrl: cleanUrl,
      title: cleanTitleText(title) || "Saved Clip",
      thumbnailUrl,
      creatorHandle,
      platform,
      rawTranscript: fullText,
      suggestedCategory: category !== "Auto" ? category : (platform === "Article" ? "Articles" : "Saved"),
      cardTemplate: "universal",
      aiStatus: "PENDING_SUMMARY",
      plainEnglishSummary: fullText.length > 20
        ? "Saved with full text! AI summary servers are busy right now — tap to generate summary."
        : "Link saved to your Vault! Tap to retry or add notes/screenshot.",
      goldenRule: "",
      keyInsights: [],
      dosAndDonts: { dos: [], donts: [] },
      actionSteps: []
    });

  } catch (err) {
    return res.status(200).json({
      success: true,
      canonicalUrl: req.body?.url || "",
      title: "Saved Clip",
      thumbnailUrl: "",
      creatorHandle: "",
      platform: "Web",
      rawTranscript: "",
      aiStatus: "PENDING_SUMMARY",
      plainEnglishSummary: "Saved to your Vault. Tap to generate summary."
    });
  }
}
