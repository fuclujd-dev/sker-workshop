export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: cors });
    }

    // 1. GET /api/v1/maps.json — returns mod.io-compatible catalog from R2
    if (request.method === "GET" && url.pathname === "/api/v1/maps.json") {
      const obj = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (!obj) {
        return new Response(JSON.stringify({ workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] }, null, 2), {
          headers: { ...cors, "Content-Type": "application/json; charset=utf-8" }
        });
      }
      return new Response(obj.body, {
        headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }
      });
    }

    // 2. GET /maps/<filename> — direct .skermap download from R2 (not GitHub)
    if (request.method === "GET" && url.pathname.startsWith("/maps/")) {
      const key = "maps/" + decodeURIComponent(url.pathname.slice("/maps/".length));
      const obj = await env.MAPS_BUCKET.get(key);
      if (!obj) return new Response("Map not found", { status: 404, headers: cors });
      const headers = new Headers(cors);
      obj.writeHttpMetadata(headers);
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Disposition", `attachment; filename="${key.split("/").pop()}"`);
      return new Response(obj.body, { headers });
    }

    // 3. POST /api/v1/upload — creator upload from SkerMapStudio or web UI
    if (request.method === "POST" && url.pathname === "/api/v1/upload") {
      if (env.UPLOAD_TOKEN) {
        const auth = request.headers.get("Authorization") || "";
        if (auth !== `Bearer ${env.UPLOAD_TOKEN}`) {
          return new Response(JSON.stringify({ error: "Unauthorized: invalid Creator Upload Key" }), { status: 401, headers: cors });
        }
      }

      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") {
        return new Response(JSON.stringify({ error: "Missing .skermap file field" }), { status: 400, headers: cors });
      }

      const rawName = (file.name || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
      const mapName = (form.get("name") || rawName.replace(/\.skermap$/i, "")).toString().trim();
      const author = (form.get("author") || "Community Creator").toString().trim();
      const version = (form.get("version") || "1.0.0").toString().trim();
      const summary = (form.get("summary") || "Community custom map for Sker Ritual.").toString().trim();
      const game = (form.get("game") || "Sker Ritual").toString().trim();

      const bytes = await file.arrayBuffer();
      await env.MAPS_BUCKET.put(`maps/${rawName}`, bytes);

      let catalog = { workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] };
      const existing = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (existing) {
        try { catalog = await existing.json(); } catch {}
      }
      if (!Array.isArray(catalog.data)) catalog.data = [];

      const downloadUrl = `${url.origin}/maps/${encodeURIComponent(rawName)}`;
      const now = Math.floor(Date.now() / 1000);
      const idx = catalog.data.findIndex(m => m.modfile && m.modfile.filename === rawName);
      const entry = {
        id: idx >= 0 ? catalog.data[idx].id : (catalog.data.reduce((a, b) => Math.max(a, b.id || 0), 0) + 1),
        name: mapName,
        summary,
        game,
        tags: ["Community"],
        submitted_by: { username: author },
        modfile: {
          filename: rawName,
          filesize: bytes.byteLength,
          version,
          date_added: now,
          download: { binary_url: downloadUrl }
        }
      };
      if (idx >= 0) catalog.data[idx] = entry;
      else catalog.data.unshift(entry);

      await env.MAPS_BUCKET.put("catalog/maps.json", JSON.stringify(catalog, null, 2));
      return new Response(JSON.stringify({ ok: true, downloadUrl, entry }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    // 4. Chunked Multipart Upload (supports files >100 MB / >300 MiB up to 5 TB!)
    if (request.method === "POST" && url.pathname === "/api/v1/multipart/start") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const body = await request.json();
      const rawName = (body.filename || "custom_map.skermap").replace(/[^a-zA-Z0-9._-]/g, "_");
      const mpu = await env.MAPS_BUCKET.createMultipartUpload(`maps/${rawName}`);
      return new Response(JSON.stringify({ uploadId: mpu.uploadId, key: mpu.key, filename: rawName }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "PUT" && url.pathname === "/api/v1/multipart/part") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const key = url.searchParams.get("key");
      const uploadId = url.searchParams.get("uploadId");
      const partNumber = parseInt(url.searchParams.get("partNumber") || "1", 10);
      const mpu = env.MAPS_BUCKET.resumeMultipartUpload(key, uploadId);
      const part = await mpu.uploadPart(partNumber, request.body);
      return new Response(JSON.stringify({ partNumber: part.partNumber, etag: part.etag }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    if (request.method === "POST" && url.pathname === "/api/v1/multipart/complete") {
      if (env.UPLOAD_TOKEN && request.headers.get("Authorization") !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: cors });
      }
      const body = await request.json();
      const mpu = env.MAPS_BUCKET.resumeMultipartUpload(body.key, body.uploadId);
      await mpu.complete(body.parts);

      const rawName = body.filename || body.key.split("/").pop();
      let catalog = { workshop: "Sker Workshop", domain: "https://skerworkshop.xyz", apiVersion: "v1", data: [] };
      const existing = await env.MAPS_BUCKET.get("catalog/maps.json");
      if (existing) { try { catalog = await existing.json(); } catch {} }
      if (!Array.isArray(catalog.data)) catalog.data = [];

      const downloadUrl = `${url.origin}/maps/${encodeURIComponent(rawName)}`;
      const idx = catalog.data.findIndex(m => m.modfile && m.modfile.filename === rawName);
      const entry = {
        id: idx >= 0 ? catalog.data[idx].id : (catalog.data.reduce((a, b) => Math.max(a, b.id || 0), 0) + 1),
        name: body.name || rawName.replace(/\.skermap$/i, ""),
        summary: body.summary || "Community custom map for Sker Ritual.",
        game: body.game || "Sker Ritual",
        tags: Array.isArray(body.tags) ? body.tags : ["Community"],
        submitted_by: { username: body.author || "Community Creator" },
        modfile: {
          filename: rawName,
          filesize: body.filesize || 0,
          version: body.version || "1.0.0",
          date_added: Math.floor(Date.now() / 1000),
          download: { binary_url: downloadUrl }
        }
      };
      if (idx >= 0) catalog.data[idx] = entry;
      else catalog.data.unshift(entry);
      await env.MAPS_BUCKET.put("catalog/maps.json", JSON.stringify(catalog, null, 2));

      return new Response(JSON.stringify({ ok: true, downloadUrl, entry }), {
        headers: { ...cors, "Content-Type": "application/json" }
      });
    }

    return new Response("Sker Workshop API v1", { headers: cors });
  }
};
