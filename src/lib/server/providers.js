import "server-only";
import twilio from "twilio";
import { Client as QStashClient, Receiver as QStashReceiver } from "@upstash/qstash";

// Twilio and QStash adapters. Swappable: the safety engine only needs send/delete and schedule/cancel.

export function createTwilioSms(env) {
  if (!env.twilioAccountSid || !env.twilioAuthToken) {
    return {
      async send({ to, from, body }) {
        console.warn(`[twilio-dev] SMS skipped (no Twilio keys) -> to=${to} from=${from ?? "messaging-service"} body=${JSON.stringify(body)}`);
        return { sid: `SM_DEV_${Date.now()}` };
      },
      async deleteMessage(sid) {
        console.warn(`[twilio-dev] deleteMessage skipped -> sid=${sid}`);
      },
      async deleteCall(sid) {
        console.warn(`[twilio-dev] deleteCall skipped -> sid=${sid}`);
      },
    };
  }
  const client = twilio(env.twilioAccountSid, env.twilioAuthToken);
  return {
    async send({ to, from, body, statusCallback }) {
      const msg = await client.messages.create({
        to,
        body,
        ...(from ? { from } : { messagingServiceSid: env.twilioMessagingServiceSid }),
        ...(statusCallback ? { statusCallback } : {}),
      });
      return { sid: msg.sid };
    },
    async deleteMessage(sid) {
      await client.messages(sid).remove();
    },
    async deleteCall(sid) {
      // The connected leg is a child call; delete it with the parent.
      for (const child of await client.calls.list({ parentCallSid: sid, limit: 20 })) {
        await client.calls(child.sid).remove();
      }
      await client.calls(sid).remove();
    },
  };
}

/** Verifies the X-Twilio-Signature header (scope: every incoming webhook must verify its signature). */
export function isValidTwilioRequest(env, { signature, url, params }) {
  if (!signature || !env.twilioAuthToken) return false;
  return twilio.validateRequest(env.twilioAuthToken, signature, url, params);
}

export function createQStashScheduler(env) {
  const client = new QStashClient({
    token: env.qstashToken,
    ...(env.qstashUrl ? { baseUrl: env.qstashUrl } : {}),
  });
  return {
    async schedule({ path, body, delaySeconds }) {
      const res = await client.publishJSON({
        url: `${env.appBaseUrl}${path}`,
        body,
        delay: delaySeconds,
        retries: 3,
      });
      return res.messageId;
    },
    async cancel(jobId) {
      await client.messages.cancel(jobId);
    },
  };
}

/** Verifies the Upstash-Signature header on scheduled job callbacks. */
export async function isValidQStashRequest(env, { signature, body, url }) {
  if (!signature) return false;
  const receiver = new QStashReceiver({
    currentSigningKey: env.qstashCurrentSigningKey,
    nextSigningKey: env.qstashNextSigningKey,
  });
  try {
    return await receiver.verify({ signature, body, url });
  } catch {
    return false;
  }
}
