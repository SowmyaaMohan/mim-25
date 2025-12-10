import type { Express } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import path from "path";
import fs from "fs";
import multer from "multer";
import { Readable } from "stream";
import { exec } from "child_process";

const upload = multer({ 
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 } // 25MB limit
});

const openai = new OpenAI({
  baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL || undefined,
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY || process.env.OPENAI_API_KEY,
});

// Direct OpenAI client for TTS (bypasses Replit proxy which doesn't support audio/speech)
const openaiDirect = new OpenAI({
  apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY || process.env.OPENAI_API_KEY,
  // No baseURL - uses default OpenAI API directly
});

// Initialize Gemini for audio transcription (works on Raspberry Pi)
const gemini = new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY || "",
  httpOptions: {
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL || undefined,
  }
});

// Broadcast state for classroom mode (laptop broadcasts, Pi views)
interface BroadcastState {
  originalText: string;
  translatedText: string;
  sourceLanguage: string;
  targetLanguage: string;
  timestamp: number;
  audioBase64?: string;  // TTS audio for Pi to play
  signWord?: string;     // Current sign language word
}

let currentBroadcast: BroadcastState = {
  originalText: "",
  translatedText: "",
  sourceLanguage: "en",
  targetLanguage: "es",
  timestamp: Date.now(),
};

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // AI-powered sign language matching endpoint
  app.post("/api/ai/sign-match", async (req, res) => {
    try {
      const { text, availableSigns } = req.body;
      
      if (!text || !availableSigns) {
        return res.status(400).json({ error: "Missing text or availableSigns" });
      }

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are a sign language expert. Given a spoken phrase and a list of available sign words, identify the most relevant sign word that best represents the key meaning of the phrase. Return ONLY the matching word from the list, nothing else. If no good match exists, return "none".`
          },
          {
            role: "user",
            content: `Phrase: "${text}"\nAvailable signs: ${availableSigns.join(", ")}\n\nWhich sign best represents this phrase?`
          }
        ],
        max_tokens: 20,
        temperature: 0.3
      });

      const matchedSign = response.choices[0]?.message?.content?.trim().toLowerCase() || "none";
      
      res.json({ matchedSign: availableSigns.includes(matchedSign) ? matchedSign : null });
    } catch (error) {
      console.error("AI sign matching error:", error);
      res.status(500).json({ error: "AI processing failed" });
    }
  });

  // AI-powered contextual sign suggestion
  app.post("/api/ai/suggest-signs", async (req, res) => {
    try {
      const { text } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are a sign language interpreter. Given spoken text, identify the 3 most important keywords that should be signed. Return them as a comma-separated list of simple words. Focus on nouns, verbs, and key concepts.`
          },
          {
            role: "user",
            content: `Text: "${text}"\n\nWhat are the 3 most important words to sign?`
          }
        ],
        max_tokens: 50,
        temperature: 0.3
      });

      const suggestedWords = response.choices[0]?.message?.content?.trim().toLowerCase().split(",").map(w => w.trim()) || [];
      
      res.json({ suggestedWords });
    } catch (error) {
      console.error("AI sign suggestion error:", error);
      res.status(500).json({ error: "AI processing failed" });
    }
  });

  // AI-powered colloquial Tamil translation - natural slang style
  app.post("/api/ai/colloquial-tamil", async (req, res) => {
    try {
      const { text, formalTamil } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are a native Tamil speaker from Chennai who speaks natural, everyday colloquial Tamil (பேச்சு தமிழ்). Convert the given English text to authentic spoken Tamil slang.

IMPORTANT RULES:
1. Use casual Chennai/Madras Tamil slang and expressions
2. Add natural filler words: "டா", "மச்சி", "பா", "டி", "ஏய்", "அட", "போங்கடா", "சும்மா", "கலக்கு"
3. Use shortened forms: "வந்துட்டேன்" instead of "வந்துவிட்டேன்", "போயிட்டேன்" instead of "போய்விட்டேன்"
4. Drop formal endings - use "சொல்லு" not "சொல்லுங்கள்"
5. Use trendy expressions: "செம்ம", "மாஸ்", "கில்லி", "ஜோர்", "ஓகே", "கூல்"
6. Mix English words naturally like locals do: "bro", "ok", "super", "nice", "cool"
7. Use "ங்க" for casual respect, "டா/டி" for friends
8. Add emotion markers: "ஐயோ", "அட", "சே", "ஆஹா", "வாவ்"
9. Keep it natural - like texting a friend or chatting casually
10. NEVER use formal/literary Tamil

Examples:
- "How are you?" → "என்னடா, நல்லா இருக்கியா மச்சி?"
- "I'm going to school" → "நான் ஸ்கூல் போறேன் பா"
- "This is very good" → "இது செம்மா நல்லா இருக்கு டா!"
- "Please wait" → "கொஞ்சம் wait பண்ணுடா"
- "Thank you very much" → "செம thanks மச்சி!"

Return ONLY the colloquial Tamil text, nothing else.`
          },
          {
            role: "user",
            content: `English: "${text}"${formalTamil ? `\nFormal Tamil: "${formalTamil}"` : ''}\n\nConvert to natural Chennai slang Tamil:`
          }
        ],
        max_tokens: 300,
        temperature: 0.7
      });

      const colloquialTamil = response.choices[0]?.message?.content?.trim() || formalTamil || text;
      
      res.json({ colloquialTamil });
    } catch (error) {
      console.error("Colloquial Tamil error:", error);
      res.json({ colloquialTamil: req.body.formalTamil || req.body.text || "" });
    }
  });

  // General translation endpoint - translate between any languages
  app.post("/api/translate", async (req, res) => {
    try {
      const { text, sourceLang, targetLang } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      // Map language codes to full names for better translation
      const langNames: Record<string, string> = {
        'en': 'English', 'es': 'Spanish', 'fr': 'French', 'de': 'German',
        'it': 'Italian', 'pt': 'Portuguese', 'zh': 'Chinese (Simplified)',
        'ja': 'Japanese', 'ko': 'Korean', 'ar': 'Arabic', 'hi': 'Hindi',
        'ta': 'Tamil', 'te': 'Telugu', 'ml': 'Malayalam', 'kn': 'Kannada',
        'ru': 'Russian', 'nl': 'Dutch', 'pl': 'Polish', 'tr': 'Turkish',
        'vi': 'Vietnamese', 'th': 'Thai', 'id': 'Indonesian', 'ms': 'Malay'
      };

      const sourceLanguage = langNames[sourceLang] || sourceLang || 'English';
      const targetLanguage = langNames[targetLang] || targetLang || 'Spanish';

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are a professional translator. Translate the given text from ${sourceLanguage} to ${targetLanguage}. 
            
Rules:
1. Provide ONLY the translated text, nothing else
2. Maintain the original meaning and tone
3. Use natural, conversational language appropriate for the target language
4. Do not add explanations or notes`
          },
          {
            role: "user",
            content: text
          }
        ],
        max_tokens: 500,
        temperature: 0.3
      });

      const translatedText = response.choices[0]?.message?.content?.trim() || text;
      
      res.json({ translatedText, sourceLang, targetLang });
    } catch (error) {
      console.error("Translation error:", error);
      res.status(500).json({ error: "Translation failed", translatedText: req.body.text || "" });
    }
  });

  // AI-powered colloquial Tamil INPUT processing - understand slang and convert to standard text
  app.post("/api/ai/process-tamil-input", async (req, res) => {
    try {
      const { tamilText } = req.body;
      
      if (!tamilText) {
        return res.status(400).json({ error: "Missing tamilText" });
      }

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are a Tamil language expert who understands both formal and colloquial Chennai/Madras Tamil (பேச்சு தமிழ்). 

Your task is to:
1. Understand the colloquial Tamil input (which may include slang, Tanglish, and casual expressions)
2. Convert it to clear English for translation purposes

UNDERSTAND these common Tamil slang/colloquial patterns:
- "மச்சி", "டா", "டி", "பா" = casual friend markers (bro, dude)
- "செம்ம", "மாஸ்", "கில்லி" = awesome, super, cool
- "வந்துட்டேன்" = வந்துவிட்டேன் (I came)
- "போயிட்டேன்" = போய்விட்டேன் (I went)
- "என்னடா", "என்னப்பா" = what's up, what happened
- "சரி" = okay
- "ஐயோ", "அட" = exclamations
- "துட்டு" = money (slang)
- "சாப்பாடு", "வெட்டு" = food/eating
- Tanglish mixing: Tamil with English words

Return ONLY the English translation of what they meant to say. Keep it natural.
Examples:
- "என்னடா நல்லா இருக்கியா மச்சி?" → "Hey, how are you doing bro?"
- "நான் ஸ்கூல் போறேன் பா" → "I'm going to school"
- "செம thanks மச்சி!" → "Thanks so much bro!"
- "கொஞ்சம் wait பண்ணுடா" → "Please wait a moment"`
          },
          {
            role: "user",
            content: `Tamil input: "${tamilText}"\n\nWhat does this mean in English?`
          }
        ],
        max_tokens: 200,
        temperature: 0.3
      });

      const englishText = response.choices[0]?.message?.content?.trim() || tamilText;
      
      res.json({ englishText, originalTamil: tamilText });
    } catch (error) {
      console.error("Tamil input processing error:", error);
      res.json({ englishText: req.body.tamilText || "", originalTamil: req.body.tamilText || "" });
    }
  });

  // AI-powered topic detection - classify speech content by topic
  app.post("/api/ai/detect-topic", async (req, res) => {
    try {
      const { text } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are an educational content classifier. Analyze the given speech/text and identify its primary topic.

TOPICS TO CLASSIFY INTO:
- Mathematics (algebra, calculus, geometry, statistics)
- Physics (mechanics, thermodynamics, electricity, quantum)
- Chemistry (elements, reactions, organic, inorganic)
- Biology (cells, genetics, anatomy, ecology)
- History (ancient, medieval, modern, world events)
- Geography (countries, climate, landforms, maps)
- Literature (poetry, novels, grammar, writing)
- Computer Science (programming, algorithms, AI, databases)
- Economics (markets, finance, trade, business)
- General Conversation (greetings, daily life, casual talk)
- Language Learning (vocabulary, phrases, translations)
- Science (general scientific topics)
- Education (learning, teaching, school topics)

Return ONLY the topic name (e.g., "Mathematics", "Physics", "General Conversation").
If uncertain, return "General Conversation".`
          },
          {
            role: "user",
            content: `Classify this speech: "${text}"`
          }
        ],
        max_tokens: 30,
        temperature: 0.2
      });

      const topic = response.choices[0]?.message?.content?.trim() || "General Conversation";
      
      res.json({ topic });
    } catch (error) {
      console.error("Topic detection error:", error);
      res.json({ topic: "General Conversation" }); // Fallback
    }
  });

  // AI-powered speech correction for better transcription accuracy
  app.post("/api/ai/correct-speech", async (req, res) => {
    try {
      const { text } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          {
            role: "system",
            content: `You are a speech transcription corrector. Fix common speech recognition errors in the given text:
- Fix homophones (their/there/they're, your/you're, etc.)
- Fix misheard words based on context
- Fix grammatical errors from speech-to-text
- Maintain the original meaning and intent
- Keep proper nouns and technical terms intact
- Return ONLY the corrected text, nothing else.
If the text is already correct, return it unchanged.`
          },
          {
            role: "user",
            content: text
          }
        ],
        max_tokens: 200,
        temperature: 0.2
      });

      const correctedText = response.choices[0]?.message?.content?.trim() || text;
      
      res.json({ correctedText });
    } catch (error) {
      console.error("Speech correction error:", error);
      res.json({ correctedText: req.body.text || "" });
    }
  });

  // Serve Raspberry Pi client package for download
  app.get("/pi_client.zip", (req, res) => {
    const zipPath = path.join(process.cwd(), "pi_client.zip");
    if (fs.existsSync(zipPath)) {
      res.download(zipPath, "pi_client.zip");
    } else {
      res.status(404).json({ error: "Pi client package not found" });
    }
  });

  // Serve Raspberry Pi setup guide
  app.get("/api/pi-setup", (req, res) => {
    const mdPath = path.join(process.cwd(), "RASPBERRY_PI_SETUP.md");
    if (fs.existsSync(mdPath)) {
      const content = fs.readFileSync(mdPath, "utf-8");
      res.json({ content });
    } else {
      res.status(404).json({ error: "Setup guide not found" });
    }
  });

  // OpenAI Text-to-Speech endpoint for high-quality audio output
  app.post("/api/ai/tts", async (req, res) => {
    try {
      const { text, voice = "nova", speed = 1.0 } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      // Limit text length to prevent excessive API costs
      const truncatedText = text.slice(0, 1000);

      const response = await openaiDirect.audio.speech.create({
        model: "tts-1",
        voice: voice as "alloy" | "echo" | "fable" | "onyx" | "nova" | "shimmer",
        input: truncatedText,
        response_format: "mp3",
        speed: Math.max(0.25, Math.min(4.0, speed))
      });

      // OpenAI SDK returns a Response object - convert to buffer properly
      const buffer = Buffer.from(await response.arrayBuffer());
      const base64Audio = buffer.toString('base64');
      
      res.json({ 
        audio: base64Audio,
        format: "mp3"
      });
    } catch (error) {
      console.error("TTS error:", error);
      res.status(500).json({ error: "TTS processing failed" });
    }
  });

  // Speech-to-Text endpoint using Gemini for audio transcription (works on Raspberry Pi)
  app.post("/api/ai/stt", upload.single('audio') as any, async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No audio file provided" });
      }

      const language = req.body.language || 'en';
      
      // Convert audio buffer to base64 for Gemini
      const audioBase64 = req.file.buffer.toString('base64');
      const mimeType = req.file.mimetype || 'audio/webm';
      
      // Use Gemini for audio transcription
      const response = await gemini.models.generateContent({
        model: "gemini-2.0-flash",
        contents: [{
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: mimeType,
                data: audioBase64
              }
            },
            {
              text: `Transcribe this audio to text. The speaker is speaking in ${language}. Return ONLY the transcribed text, nothing else. If no speech is detected or audio is unclear, return an empty string.`
            }
          ]
        }]
      });

      const transcribedText = response.text?.trim() || '';
      
      res.json({ 
        text: transcribedText,
        success: true
      });
    } catch (error) {
      console.error("STT error:", error);
      res.status(500).json({ error: "Speech-to-text processing failed" });
    }
  });

  // Linux device detection endpoint (for Raspberry Pi)
  // Detects audio and video devices directly from OS, bypassing browser limitations
  app.get("/api/devices/detect", async (req, res) => {
    const devices = {
      audio: [] as { id: string; name: string; type: string }[],
      video: [] as { id: string; name: string; type: string }[],
      platform: process.platform
    };

    // Detect audio devices using arecord (Linux/Pi)
    try {
      await new Promise<void>((resolve) => {
        exec('arecord -l 2>/dev/null', (error, stdout) => {
          if (!error && stdout) {
            const lines = stdout.split('\n');
            for (const line of lines) {
              // Parse lines like: "card 2: Device [USB PnP Sound Device], device 0: USB Audio [USB Audio]"
              const match = line.match(/card (\d+):.*\[(.+?)\]/);
              if (match) {
                devices.audio.push({
                  id: `hw:${match[1]},0`,
                  name: match[2],
                  type: 'audioinput'
                });
              }
            }
          }
          resolve();
        });
      });
    } catch (e) {
      console.log("arecord not available");
    }

    // Detect video devices using v4l2 (Linux/Pi)
    try {
      await new Promise<void>((resolve) => {
        exec('ls /dev/video* 2>/dev/null', (error, stdout) => {
          if (!error && stdout) {
            const videoDevices = stdout.trim().split('\n').filter(d => d);
            videoDevices.forEach((dev, i) => {
              devices.video.push({
                id: dev,
                name: `Camera ${i + 1} (${dev})`,
                type: 'videoinput'
              });
            });
          }
          resolve();
        });
      });
    } catch (e) {
      console.log("No video devices found");
    }

    // If on non-Linux (dev machine), return mock devices for testing
    if (devices.audio.length === 0 && devices.video.length === 0) {
      // Check if we're on a system with different device detection
      devices.audio.push({
        id: 'default',
        name: 'Default Microphone',
        type: 'audioinput'
      });
    }

    res.json(devices);
  });

  // ============ CLASSROOM BROADCAST MODE ============
  // Broadcaster (laptop) sends translations here
  app.post("/api/broadcast", async (req, res) => {
    const { originalText, translatedText, sourceLanguage, targetLanguage, signWord } = req.body;
    
    currentBroadcast = {
      originalText: originalText || "",
      translatedText: translatedText || "",
      sourceLanguage: sourceLanguage || "en",
      targetLanguage: targetLanguage || "es",
      timestamp: Date.now(),
      signWord: signWord || undefined,
    };
    
    res.json({ success: true, timestamp: currentBroadcast.timestamp });
  });

  // Viewer (Pi) polls for latest translation
  app.get("/api/broadcast", (req, res) => {
    const since = parseInt(req.query.since as string) || 0;
    
    // Only return if there's new content
    if (currentBroadcast.timestamp > since) {
      res.json({
        hasUpdate: true,
        ...currentBroadcast
      });
    } else {
      res.json({ hasUpdate: false, timestamp: currentBroadcast.timestamp });
    }
  });

  // Generate TTS audio for the translated text (Pi calls this to get audio)
  app.post("/api/broadcast/tts", async (req, res) => {
    try {
      const { text, language } = req.body;
      
      if (!text) {
        return res.status(400).json({ error: "Missing text" });
      }

      // Map language codes to voices
      const voiceMap: Record<string, string> = {
        'es': 'alloy', 'fr': 'nova', 'de': 'onyx', 'zh': 'shimmer',
        'ja': 'echo', 'ko': 'fable', 'pt': 'alloy', 'it': 'nova',
        'ru': 'onyx', 'ar': 'shimmer', 'hi': 'echo', 'en': 'alloy'
      };
      
      const voice = voiceMap[language] || 'alloy';

      const mp3 = await openaiDirect.audio.speech.create({
        model: "tts-1",
        voice: voice as any,
        input: text,
        speed: 0.9
      });

      const buffer = Buffer.from(await mp3.arrayBuffer());
      const audioBase64 = buffer.toString('base64');

      res.json({ 
        success: true, 
        audioBase64,
        contentType: 'audio/mpeg'
      });
    } catch (error) {
      console.error("TTS error:", error);
      res.status(500).json({ error: "TTS failed" });
    }
  });

  // Reset broadcast state
  app.post("/api/broadcast/reset", (req, res) => {
    currentBroadcast = {
      originalText: "",
      translatedText: "",
      sourceLanguage: "en",
      targetLanguage: "es",
      timestamp: Date.now(),
    };
    res.json({ success: true });
  });

  return httpServer;
}
