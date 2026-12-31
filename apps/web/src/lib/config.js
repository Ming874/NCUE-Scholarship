import { supabaseServer } from './supabase/server';

// 設定值短暫快取：一次 AI 對話會讀好幾次 GEMINI_API_KEY 等設定，原本每次都查一次 DB。
// 後台修改走 /api/admin/settings 或 setSystemConfig 時會立即失效；直接改 DB 最慢 30 秒生效。
const CONFIG_TTL_MS = 30_000;
const configCache = new Map(); // key -> { value, expires }

export function invalidateSystemConfig(key) {
  if (key) configCache.delete(key);
  else configCache.clear();
}

/**
 * Retrieves a system configuration value.
 * Priority: Database (system_settings) -> Environment Variable (process.env)
 * 
 * @param {string} key The configuration key (e.g., 'GEMINI_API_KEY')
 * @returns {Promise<string|null>} The configuration value
 */
export async function getSystemConfig(key) {
  const cached = configCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  const value = await readSystemConfig(key);
  configCache.set(key, { value, expires: Date.now() + CONFIG_TTL_MS });
  return value;
}

async function readSystemConfig(key) {
  try {
    // 1. Try fetching from Database
    // We use supabaseServer (Service Role) to bypass RLS, ensuring we can read settings even if the user context is normal.
    const { data, error } = await supabaseServer
      .from('system_settings')
      .select('value')
      .eq('key', key)
      .single();

    if (!error && data?.value) {
      return data.value;
    }
  } catch (err) {
    // Silent error, proceed to fallback
    // console.warn(`[Config] Database lookup failed for ${key}, using fallback.`);
  }

  // 2. Fallback to Environment Variable
  // We handle specific keys to ensure backward compatibility or correct mapping
  if (key === 'GEMINI_API_KEY') {
    return process.env.GEMINI_API_KEY || process.env.NEXT_PUBLIC_GEMINI_API_KEY || null;
  }
  
  return process.env[key] || null;
}

/**
 * 寫入 / 更新系統設定值（key 唯一）。供伺服器端流程持久化狀態使用，
 * 例如 AI 品質評估的「上次評估時間」游標。
 * @param {string} key
 * @param {string} value
 * @returns {Promise<boolean>} 是否成功
 */
export async function setSystemConfig(key, value) {
  try {
    const { error } = await supabaseServer
      .from('system_settings')
      .upsert({ key, value: String(value) }, { onConflict: 'key' });
    invalidateSystemConfig(key);
    return !error;
  } catch (err) {
    console.warn(`[Config] Failed to set ${key}:`, err.message);
    return false;
  }
}

/**
 * Retrieves public system configurations.
 * Only returns keys safe for client-side usage.
 * 
 * @returns {Promise<Object>} Object containing public keys
 */
export async function getPublicSystemConfig() {
  const tinyMceKey = await getSystemConfig('NEXT_PUBLIC_TINYMCE_API_KEY');
  const aiAssistantEnabled = await getSystemConfig('AI_ASSISTANT_ENABLED');
  
  return {
    NEXT_PUBLIC_TINYMCE_API_KEY: tinyMceKey || '',
    // Default to true if not set
    AI_ASSISTANT_ENABLED: aiAssistantEnabled !== 'false'
  };
}
