@echo off
rem ============================================================
rem  Pick ONE block. Comment the other with "rem".
rem ============================================================

rem ---- Block A: cloud model (closest to "the real me") ----
rem Sign up at https://cloud.siliconflow.cn (free credits), copy the key here:
set LLM_BASE=https://api.siliconflow.cn/v1/chat/completions
set LLM_MODEL=deepseek-ai/DeepSeek-V3
set LLM_KEY=PASTE_YOUR_KEY_HERE

rem ---- Block B: local Ollama (free, needs RAM) ----
rem set LLM_BASE=http://127.0.0.1:11434/v1/chat/completions
rem set LLM_MODEL=qwen2.5:3b
rem set LLM_KEY=

rem ---- Optional ----
rem set PERSONA_FILE=%~dp0persona.txt
rem set HUMAN_ONLY=1
rem set COOLDOWN_MS=8000
