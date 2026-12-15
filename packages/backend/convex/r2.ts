import { mutation } from "./_generated/server";
import { getOrCreateUser } from "./users";
import { R2 } from "@convex-dev/r2";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";

export const r2 = new R2(components.r2);

/** Client API consumed by the useUploadFile hook on the frontend. */
export const { generateUploadUrl, syncMetadata } = r2.clientApi<DataModel>({
  checkUpload: async (ctx) => {
    if (!(await ctx.auth.getUserIdentity())) throw new Error("Unauthorized");
  },
  onUpload: async (_ctx, _bucket, _key) => {
    // Keys are tracked in messages — no extra action needed
  },
});

export const generatePdfUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const user = await getOrCreateUser(ctx);
    return r2.generateUploadUrl(`pdf/${user._id}/${crypto.randomUUID()}.pdf`);
  },
});
