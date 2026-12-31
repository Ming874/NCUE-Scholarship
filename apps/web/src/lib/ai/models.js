/**
 * 平台使用的 Gemini 模型（單一來源）
 *
 * 升級模型時只改這裡。所有伺服器端呼叫（助理 agent、金鑰驗證、PDF／附件抽取、
 * 記憶庫合併、知識缺口評估、公告生成）與 Footer 的模型標示皆引用此檔。
 * 本檔不得引入任何伺服器端相依（Footer 是 client component 會一起打包）。
 *
 * 例外：scripts/backfill-attachment-knowledge.js 為獨立 CommonJS 腳本，需手動同步。
 */
export const GEMINI_MODEL = 'gemini-helium';

/** 對外顯示用名稱（Footer） */
export const GEMINI_MODEL_LABEL = 'Gemini Helium';

/**
 * 各用途的思考等級（minimal / low / medium / high / xhigh）。
 *
 * Helium 未指定時預設 high（3.8 Flash 為 medium），思考 token 計費且拉長首字延遲，
 * 因此每個呼叫點都要明確指定。Helium 不接受自訂 temperature / topP / topK，一律不送。
 */
export const THINKING = {
    /** 網頁助理：需規劃多輪工具呼叫，維持 3.8 Flash 時期的預設等級 */
    chat: 'medium',
    /** LINE 自動回覆：reply token 有時效，逾時改用 push 會吃每月推播額度 */
    line: 'low',
    /** 管理員以來源資料生成公告：需整理表格、日期與資格條件 */
    authoring: 'medium',
    /** 知識缺口分群、FAQ 草擬（背景批次，品質優先於速度但不需深度推理） */
    analysis: 'low',
    /** 純轉換：文件轉文字、記憶庫合併、金鑰連線測試 */
    utility: 'minimal',
};

/**
 * 以 inlineData 附上檔案。PDF 額外要求「頁面影像 + 抽取文字」兩層：
 * Helium 預設只給頁面影像，表格內的數字、日期容易辨識錯誤；掃描件則仍可靠影像判讀。
 */
export function inlineFilePart(mimeType, base64Data) {
    const part = { inlineData: { mimeType, data: base64Data } };
    if (mimeType === 'application/pdf') {
        part.documentMetadata = { contentLayers: ['PAGE_IMAGE', 'PAGE_TEXT'] };
    }
    return part;
}
