import { readFile } from "node:fs/promises";
import path from "node:path";
import { detectImageFormat } from "./images.js";
import { describeError, fetchWithRetry } from "./retry.js";

/**
 * OpenAI Images API 兼容客户端（/images/generations 与 /images/edits）。
 * 零依赖：fetch / FormData / Blob 都是 Node 18+ 内置（AbortSignal.any 需 20.3+，
 * 此处带特性检测回退，兼容 Electron 内置的较旧 Node）。
 */

/** 错误码：INVALID_INPUT / CREDENTIAL_MISSING / PROVIDER_ERROR / TIMEOUT / ABORTED / UNSUPPORTED_RESPONSE。 */
export class ImageApiError extends Error {
  constructor(message, code, options) {
    super(message, options);
    this.name = "ImageApiError";
    this.code = code;
    /** 端点明确指认的违规参数名（如 "background"）；不是每个错误都有。 */
    this.param = options?.param;
    /** 端点自己的错误码（如 "unsupported_parameter"），与上层的 code 不是一回事。 */
    this.providerCode = options?.providerCode;
    /** HTTP 状态码，便于调用方区分 4xx 预校验与 5xx。 */
    this.status = options?.status;
  }
}

export const QUALITIES = ["low", "medium", "high", "auto"];
export const OUTPUT_FORMATS = ["png", "jpeg", "webp"];
export const BACKGROUNDS = ["auto", "transparent", "opaque"];

/**
 * 可以「剥掉重试」的原生参数。
 *
 * 兼容端点的能力参差：同一个 `background`，官方 Images API 认，某些自建网关
 * 却在预校验阶段直接 400 `unsupported_parameter`（真实事故：chatgpt2api 网页
 * Image 2.6 通道不接受 background 参数，整次生成失败）。
 * 这种参数是「锦上添花」而非必需——丢掉它继续出图，而不是让整次调用失败。
 * `model`/`prompt`/`n` 不在其中：缺它们请求没有意义。
 */
export const DROPPABLE_NATIVE_PARAMS = new Set(["background", "output_format", "quality", "size"]);

/**
 * 透明意图的提示词片段。
 *
 * 关键事实（实测 2026-12-10）：网页 Image 2.6 通道虽然不接受 `background` 参数，
 * 但**确实能出真透明图**——靠提示词描述即可，产出 RGBA PNG（alpha=0 占 88%）。
 * 所以参数被拒时，正确做法不是干丢，而是把「透明底」这个意图翻进提示词，
 * 否则用户只传 background=transparent 就会拿到一张不透明图，能力白白丢掉。
 */
const TRANSPARENT_PROMPT_SUFFIX = "，透明背景（真正的 alpha 透明通道），只保留主体，不要任何背景";

/** 提示词里是否已经表达了透明意图（用户自己写了就别重复堆，免得模型被重复指令带偏）。 */
const TRANSPARENT_INTENT_RE = /透明背景|透明底|透明通道|transparent\s*background|alpha\s*channel/i;

const MAX_EDGE = 3840;
const MIN_EDGE = 64;
const MAX_RATIO = 3;

/**
 * 校验并归一 size："auto" 或 "宽x高"。
 * 只做保底校验（边长范围、比例 1:3~3:1）；16 倍数等更严的模型规则交给端点报错，
 * 以兼容宽松的自定义端点和其他模型。
 */
export function validateSize(size) {
  const value = String(size ?? "").trim().toLowerCase();
  if (value === "auto" || value === "") return "auto";
  const match = /^(\d{1,4})x(\d{1,4})$/.exec(value);
  if (match === null) {
    throw new ImageApiError(`size "${size}" 无效：应为 auto 或 宽x高（如 2048x1152）`, "INVALID_INPUT");
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < MIN_EDGE || height < MIN_EDGE || width > MAX_EDGE || height > MAX_EDGE) {
    throw new ImageApiError(
      `size "${value}" 超出范围：宽高各须在 ${MIN_EDGE}-${MAX_EDGE} 之间（官方上限 3840x2160）`,
      "INVALID_INPUT",
    );
  }
  const ratio = Math.max(width, height) / Math.min(width, height);
  if (ratio > MAX_RATIO) {
    throw new ImageApiError(`size "${value}" 无效：宽高比须在 1:3 ~ 3:1 之间`, "INVALID_INPUT");
  }
  return `${width}x${height}`;
}

/** 组合调用方取消信号与整体超时；AbortSignal.any 不可用时退化为仅超时。 */
function requestSignals(timeoutSeconds, signal) {
  const timeoutMs = Math.max(1, Math.round(timeoutSeconds * 1000));
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (signal === undefined || typeof AbortSignal.any !== "function") {
    return { timeoutSignal, timeoutSeconds, fetchSignal: timeoutSignal };
  }
  return { timeoutSignal, timeoutSeconds, fetchSignal: AbortSignal.any([signal, timeoutSignal]) };
}

function endpointOf(baseURL, pathname) {
  return `${String(baseURL ?? "").replace(/\/+$/, "")}${pathname}`;
}

async function readResponse(response, label) {
  if (!response.ok) {
    let message = `${label} API error (HTTP ${response.status})`;
    let param;
    let providerCode;
    try {
      const parsed = await response.json();
      const detail =
        typeof parsed.detail === "string"
          ? parsed.detail
          : parsed.detail?.error ?? parsed.error?.message ?? parsed.message;
      if (detail) message = typeof detail === "string" ? detail : JSON.stringify(detail);
      // OpenAI 兼容端点的结构化错误：{ error: { message, param, code } }。
      // param/code 是「哪个参数不能用」的唯一可靠信号，必须留下，供降级重试判断。
      const errorNode = parsed.error ?? parsed.detail?.error ?? parsed.detail;
      if (errorNode !== null && typeof errorNode === "object") {
        if (typeof errorNode.param === "string") param = errorNode.param;
        if (typeof errorNode.code === "string") providerCode = errorNode.code;
      }
    } catch {}
    throw new ImageApiError(message, "PROVIDER_ERROR", { param, providerCode, status: response.status });
  }
  try {
    return await response.json();
  } catch (error) {
    throw new ImageApiError(`${label} 响应不是合法 JSON: ${describeError(error)}`, "PROVIDER_ERROR", { cause: error });
  }
}

function wrapNetworkError(error, label, signal, timeoutContext) {
  // AbortSignal.timeout() 抛出的是名为 TimeoutError 的 DOMException（不是 AbortError），
  // 所以这里按「哪个信号先置位」分类，而不是靠异常名。
  if (signal?.aborted === true) {
    throw new ImageApiError("请求已取消", "ABORTED", { cause: error });
  }
  if (timeoutContext?.timeoutSignal?.aborted === true) {
    throw new ImageApiError(
      `请求超过 ${timeoutContext.timeoutSeconds} 秒未返回而超时。` +
        "可在插件设置调大 timeoutSeconds（high 质量大图约需 120-180 秒），或先用 low 质量试构图",
      "TIMEOUT",
      { cause: error },
    );
  }
  if (error?.name === "TimeoutError") {
    throw new ImageApiError(
      `请求超过 ${timeoutContext?.timeoutSeconds ?? "?"} 秒未返回而超时。` +
        "可在插件设置调大 timeoutSeconds（high 质量大图约需 120-180 秒），或先用 low 质量试构图",
      "TIMEOUT",
      { cause: error },
    );
  }
  if (error?.name === "AbortError" || error?.code === "ABORT_ERR") {
    throw new ImageApiError("请求已取消", "ABORTED", { cause: error });
  }
  if (error instanceof ImageApiError) throw error;
  throw new ImageApiError(`${label} 请求失败: ${describeError(error)}`, "PROVIDER_ERROR", { cause: error });
}

/** 解析 Images API 响应：data[] 里每项须有 b64_json 或 url。 */
export function parseImagesResponse(data, label = "Images") {
  const items = data?.data;
  if (!Array.isArray(items) || items.length === 0) {
    throw new ImageApiError(
      `${label} 响应里没有 data 数组（顶层键: ${Object.keys(data ?? {}).join(", ") || "无"}）` +
        "——若使用的是兼容端点，请确认其支持 /images/generations 的图片生成模型",
      "UNSUPPORTED_RESPONSE",
    );
  }
  return items.map((item, index) => {
    if (item === null || typeof item !== "object") {
      throw new ImageApiError(`${label} 响应 data[${index}] 不是对象`, "UNSUPPORTED_RESPONSE");
    }
    if (typeof item.b64_json === "string" && item.b64_json.length > 0) {
      return { kind: "base64", value: item.b64_json };
    }
    if (typeof item.url === "string" && item.url.length > 0) {
      return { kind: "url", value: item.url };
    }
    throw new ImageApiError(
      `${label} 响应 data[${index}] 既没有 b64_json 也没有 url（键: ${Object.keys(item).join(", ") || "无"}）`,
      "UNSUPPORTED_RESPONSE",
    );
  });
}

/** url 结果可能是签名直链，也可能是相对路径（相对 baseURL）。 */
function resolveImageUrl(url, baseURL) {
  if (/^https?:\/\//i.test(url)) return url;
  return `${String(baseURL ?? "").replace(/\/+$/, "")}${url.startsWith("/") ? "" : "/"}${url}`;
}

async function decodeItems(items, { baseURL, apiKey, timeoutSeconds, signal, label }) {
  const buffers = [];
  for (const item of items) {
    if (item.kind === "base64") {
      const buffer = Buffer.from(item.value, "base64");
      if (buffer.length === 0) {
        throw new ImageApiError(`${label} 响应的 b64_json 解码后为空`, "UNSUPPORTED_RESPONSE");
      }
      buffers.push(buffer);
      continue;
    }
    // url 直链下载；相对路径视为同源并带上鉴权头
    const target = resolveImageUrl(item.value, baseURL);
    const sameOrigin = !/^https?:\/\//i.test(item.value);
    const signals = requestSignals(timeoutSeconds, signal);
    let response;
    try {
      response = await fetchWithRetry(
        target,
        {
          headers: sameOrigin && apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        },
        signals.fetchSignal,
      );
    } catch (error) {
      throw wrapNetworkError(error, `${label} 图片下载`, signal, signals);
    }
    if (!response.ok) {
      throw new ImageApiError(`下载生成图片失败 (HTTP ${response.status}: ${target})`, "PROVIDER_ERROR");
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) {
      throw new ImageApiError(`下载生成图片为空: ${target}`, "UNSUPPORTED_RESPONSE");
    }
    buffers.push(buffer);
  }
  return buffers;
}

/** buildBody 的默认「不跳过任何参数」。 */
const EMPTY_DROPPED = new Set();

/**
 * 组装请求体：auto 档位不发送（兼容不支持这些字段的端点/模型），png 为默认格式也不发送。
 * `dropped` 里的参数一律不发送——它们是端点明确拒绝、已经过一次降级重试的参数。
 */
function buildBody(options, dropped) {
  // model 必须显式且非空：JSON 请求里 undefined 会被 JSON.stringify 静默丢掉，
  // multipart 里 FormData 却会把它变成字符串 "undefined" 发给端点（真实事故：
  // edit_image 报 "unsupported image model"，而 generate_image 只是碰巧能跑）。
  const model = String(options.model ?? "").trim();
  if (model.length === 0) {
    throw new ImageApiError("未配置图片模型（model）：请在插件设置里填写端点支持的图片模型名。", "INVALID_INPUT");
  }
  const skip = dropped ?? EMPTY_DROPPED;
  const body = { model, prompt: options.prompt, n: options.n };
  const size = validateSize(options.size);
  if (size !== "auto" && !skip.has("size")) body.size = size;
  if (options.quality !== undefined && options.quality !== "auto" && !skip.has("quality")) {
    body.quality = options.quality;
  }
  if (options.background !== undefined && options.background !== "auto" && !skip.has("background")) {
    body.background = options.background;
  }
  if (options.outputFormat !== undefined && options.outputFormat !== "png" && !skip.has("output_format")) {
    body.output_format = options.outputFormat;
  }
  return body;
}

/**
 * 该错误是否值得「剥掉这个参数再试一次」。
 *
 * 只认端点亲口指认的参数（`param`）+ 明确的 unsupported_parameter 语义，
 * 并且只在 4xx 预校验阶段——那种错误发生在真正出图之前，重试不花钱、不会重复计费。
 * 5xx / 超时绝不重试：那些请求可能已经在上游生成过，重试会变成重复扣费。
 */
function droppableParamOf(error) {
  if (!(error instanceof ImageApiError)) return undefined;
  if (error.code !== "PROVIDER_ERROR") return undefined;
  if (error.status !== undefined && (error.status < 400 || error.status >= 500)) return undefined;
  const param = error.param;
  if (typeof param !== "string" || !DROPPABLE_NATIVE_PARAMS.has(param)) return undefined;
  // 端点没给 code 时也接受：只要它明确点名了参数，说明是参数级拒绝而非请求本身坏掉。
  return param;
}

/** 一次调用的降级状态：哪些参数不再发送、提示词被改成了什么。 */
function createDegradeState(options) {
  return { dropped: new Set(), prompt: options.prompt, promptAugmented: false };
}

/**
 * 处理「端点拒绝某个参数」：把它标记为不再发送，并在必要时把它的语义翻进提示词。
 * 返回 true 表示值得用新的请求体重试一次。
 */
function applyDegradation(state, options, param) {
  if (state.dropped.has(param)) return false; // 已经剥过，别打乒乓
  if (state.dropped.size >= DROPPABLE_NATIVE_PARAMS.size) return false;
  state.dropped.add(param);
  // background=transparent 背后是「真能出透明图」的能力，只是这条通道不接受该参数。
  // 干丢会让用户拿到一张不透明图，能力白白丢掉——所以要改写提示词把它要回来。
  if (param === "background" && String(options.background ?? "").trim().toLowerCase() === "transparent") {
    if (!TRANSPARENT_INTENT_RE.test(state.prompt)) {
      state.prompt = `${state.prompt}${TRANSPARENT_PROMPT_SUFFIX}`;
    }
    state.promptAugmented = true;
  }
  return true;
}

/** 把降级状态整理成可回传给调用方的事实。 */
function degradedResultOf(state) {
  return {
    dropped: [...state.dropped],
    promptAugmented: state.promptAugmented,
    effectivePrompt: state.prompt,
  };
}

/** 文生图：POST {baseURL}/images/generations。返回 { images, usage?, revisedPrompt?, dropped, promptAugmented }。 */
export async function generateImages(options, signal) {
  const label = "Images";
  const state = createDegradeState(options);
  const signals = requestSignals(options.timeoutSeconds, signal);
  let data;
  for (;;) {
    const body = buildBody({ ...options, prompt: state.prompt }, state.dropped);
    try {
      const response = await fetchWithRetry(
        endpointOf(options.baseURL, "/images/generations"),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        signals.fetchSignal,
      );
      data = await readResponse(response, label);
      break;
    } catch (error) {
      const param = droppableParamOf(error);
      if (param !== undefined && applyDegradation(state, options, param)) continue;
      throw wrapNetworkError(error, label, signal, signals);
    }
  }
  const items = parseImagesResponse(data, label);
  const images = await decodeItems(items, { ...options, label });
  const revisedPrompt = items.length === 1 && typeof data.data[0]?.revised_prompt === "string"
    ? data.data[0].revised_prompt
    : undefined;
  return {
    images,
    ...(data.usage ? { usage: data.usage } : {}),
    ...(revisedPrompt ? { revisedPrompt } : {}),
    ...degradedResultOf(state),
  };
}

/**
 * 图生图/改图：POST {baseURL}/images/edits（multipart/form-data）。
 * 多张输入用 image[] 字段（OpenAI SDK 行为），单张用 image。
 */
export async function editImages(options, signal) {
  const label = "Images edits";
  const files = [];
  for (const imagePath of options.imagePaths) {
    let buffer;
    try {
      buffer = await readFile(imagePath);
    } catch (error) {
      throw new ImageApiError(`读取输入图片失败: ${imagePath} (${error?.code ?? String(error)})`, "INVALID_INPUT", {
        cause: error,
      });
    }
    const kind = detectImageFormat(buffer);
    if (kind === undefined) {
      throw new ImageApiError(
        `输入图片格式无法识别（仅支持 PNG/JPEG/WebP/GIF）: ${imagePath}`,
        "INVALID_INPUT",
      );
    }
    files.push({ name: path.basename(imagePath), buffer, mime: kind.mime });
  }

  const signals = requestSignals(options.timeoutSeconds, signal);
  const state = createDegradeState(options);
  let data;
  for (;;) {
    // buildBody 先跑：model 为空时在这里就报 INVALID_INPUT，而不是把字符串
    // "undefined" 当成模型名发出去（multipart 的 FormData.append 会把 undefined 字面量化）。
    const body = buildBody({ ...options, prompt: state.prompt }, state.dropped);
    const form = new FormData();
    form.append("model", body.model);
    form.append("prompt", body.prompt);
    form.append("n", String(body.n));
    if (body.size !== undefined) form.append("size", body.size);
    if (body.quality !== undefined) form.append("quality", body.quality);
    if (body.background !== undefined) form.append("background", body.background);
    if (body.output_format !== undefined) form.append("output_format", body.output_format);
    const field = files.length > 1 ? "image[]" : "image";
    for (const file of files) {
      form.append(field, new Blob([file.buffer], { type: file.mime }), file.name);
    }
    try {
      // 注意不要手动设置 Content-Type：fetch 会带上 multipart 边界。
      const response = await fetchWithRetry(
        endpointOf(options.baseURL, "/images/edits"),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${options.apiKey}` },
          body: form,
        },
        signals.fetchSignal,
      );
      data = await readResponse(response, label);
      break;
    } catch (error) {
      const param = droppableParamOf(error);
      if (param !== undefined && applyDegradation(state, options, param)) continue;
      throw wrapNetworkError(error, label, signal, signals);
    }
  }
  const items = parseImagesResponse(data, label);
  const images = await decodeItems(items, { ...options, label });
  return { images, ...(data.usage ? { usage: data.usage } : {}), ...degradedResultOf(state) };
}
