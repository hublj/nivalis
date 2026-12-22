import { Type } from "typebox";

const imageParamsSchema = (description: string) =>
  Type.Object({}, { additionalProperties: true, description });

export const imageGenerationDescription =
  "Generate raster images using the image model configured in Settings > Models. items supports distinct prompts and count variants; at most 10 images total. Each image may incur a charge. Generate only the requested number, report partial failures, and do not retry timeouts, cancellations or ambiguous failures without the user's request. Results contain local image paths; successful images already display in the conversation, so do not embed them as Markdown images. For edits, provide images as local paths from the session, attachments, or project. Use previous result paths to refine generated images; preserve originals. " +
  "params is a free-form JSON object forwarded to the image provider after its defaults: fill any provider parameters yourself (watermark, size, image_size, seed, steps, n, …) using the exact field names and values from that provider's API documentation; there is no per-vendor parameter list. Top-level params apply to every item and an item's params override shared keys. model, prompt and edit reference images are always set by the runtime. Some vendors accept fields that others reject; when an item fails, errorMessage carries the provider's bounded error text — read it and adjust params for a parameter-rejected request (retry once yourself when no image was produced).";

export const imageGenerationParameters = {
  params: Type.Optional(
    imageParamsSchema(
      "Optional free-form provider parameters applied to every item, e.g. {watermark:false, size:\"1024x1024\", seed:42}. Field names follow the provider's own API docs.",
    ),
  ),
  items: Type.Array(
    Type.Object({
      prompt: Type.String({ minLength: 1, maxLength: 32000 }),
      images: Type.Optional(
        Type.Union([
          Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { maxItems: 4 }),
          Type.Null(),
        ]),
      ),
      count: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
      params: Type.Optional(
        imageParamsSchema(
          "Free-form provider parameters for this item; merged over top-level params. Field names follow the provider's own API docs.",
        ),
      ),
    }),
    { minItems: 1, maxItems: 10 },
  ),
};