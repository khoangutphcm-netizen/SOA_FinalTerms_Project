import { createServer } from "node:http";
import { connect } from "./demo-accounts.mjs";
import { identity } from "./identity-handlers.mjs";
import { sendReceiptEmail } from "./identity-receipts.mjs";
import { community } from "./community-handlers.mjs";
import { profileHandlers } from "./identity-profile.mjs";
import { accountAdmin } from "./identity-admin.mjs";
import { bindHost, serviceHost, servicePort } from "./service-network.mjs";
import { createServiceMetrics } from "./grafana-prometheus/service-metrics.mjs";

export { identity } from "./identity-handlers.mjs";
export { servicePort } from "./service-network.mjs";

export async function callService(
  service,
  operation,
  input = {},
  { timeoutMs = 25000 } = {},
) {
  let response;
  let data;
  try {
    response = await fetch(
      `http://${serviceHost(service)}:${servicePort(service)}/${operation}`,
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + process.env.PCK_INTERNAL_TOKEN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    data = await response.json();
  } catch {
    throw Object.assign(new Error(service + " đang không phản hồi."), {
      status: 503,
    });
  }
  if (!response.ok)
    throw Object.assign(new Error(data.message), { status: response.status });
  return data;
}

export function startDataService(service) {
  const handlers = {
    health: async (query) => {
      await query("SELECT 1");
      return { status: "ok", message: service + " đã kết nối PostgreSQL." };
    },
    ...{ IDENTITY: { ...identity, ...profileHandlers, ...accountAdmin, "send-receipt-email": sendReceiptEmail }, COMMUNITY: community }[service],
  };
  const token = process.env.PCK_INTERNAL_TOKEN;
  if (!token) throw new Error("PCK_INTERNAL_TOKEN is required");
  const metrics = createServiceMetrics(service.toLowerCase(), Number(process.env.METRICS_PORT || (service === "IDENTITY" ? 9464 : 9465)));
  createServer(async (req, res) => {
    metrics.recordRequest(req, res);
    const send = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    };
    if (req.headers.authorization !== "Bearer " + token)
      return send(403, { message: "Yêu cầu nội bộ." });
    const operation = req.url.slice(1);
    if (req.method !== "POST" || !Object.hasOwn(handlers, operation))
      return send(404, { message: "Không tìm thấy API." });
    let client;
    try {
      const chunks = [];
      let size = 0;
      const bodyLimit = service === "IDENTITY" && operation === "profile-save" ? 148000 : 65536;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if ((size += chunk.length) > bodyLimit) {
          req.resume();
          return send(413, { message: "Yêu cầu quá lớn." });
        }
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      client = connect(service);
      client.on("error", () => {});
      await client.connect();
      const query = async (sql, params) =>
        (await client.query(sql, params)).rows;
      send(200, await handlers[operation](query, input));
    } catch (error) {
      send(error.status || 503, {
        message: error.status
          ? error.message
          : "Không xử lý được yêu cầu tại " + service + ".",
      });
    } finally {
      await client?.end().catch(() => {});
    }
  }).listen(servicePort(service), bindHost, () =>
    console.log("PCK " + service + ": " + servicePort(service)),
  );
}
