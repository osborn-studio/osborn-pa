// One chat-model filter shared by every consumer and by the sync script (design 2026-10-18-llm-registry-l0 §4).
export const NON_CHAT = /embedding|embed|tts|whisper|audio|transcri|image|dall|realtime|moderation|rerank|vision-only|live|veo|lyria|deep-research|computer-use/i;
