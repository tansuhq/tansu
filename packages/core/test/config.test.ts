import { describe, expect, it } from "vitest";
import { type ConfigResult, configFromEnvironment, parseConfig, resolveFileVariables } from "../src/config.ts";

const SECRET = "s3cr3t-v4lue";
const noFiles = (path: string): string => {
  throw new Error(`unexpected read of ${path}`);
};

function errorsOf(result: ConfigResult): string[] {
  if (result.ok) throw new Error("expected errors");
  return result.errors;
}

describe("parseConfig", () => {
  it("applies the defaults to an empty environment", () => {
    expect(parseConfig({})).toEqual({
      ok: true,
      config: {
        port: 7070,
        dataDir: "/data",
        publicUrl: null,
        logLevel: "info",
        npmRegistry: "https://registry.npmjs.org/",
        trustedHeader: null,
        trustedProxies: [],
        setupCode: null,
        backupCopyDir: null,
        safeMode: false,
        updateCheck: true,
      },
      warnings: [],
    });
  });

  it("turns the update check off with TANSU_UPDATE_CHECK=false, and nothing else", () => {
    expect(parseConfig({ TANSU_UPDATE_CHECK: "false" })).toMatchObject({ ok: true, config: { updateCheck: false } });
    expect(parseConfig({ TANSU_UPDATE_CHECK: "true" })).toMatchObject({ ok: true, config: { updateCheck: true } });
    expect(parseConfig({ TANSU_UPDATE_CHECK: "no" })).toMatchObject({
      ok: false,
      errors: ["TANSU_UPDATE_CHECK: must be true or false"],
    });
  });

  it("reads every variable it knows", () => {
    const result = parseConfig({
      TANSU_PORT: "8123",
      TANSU_DATA_DIR: "/srv/tansu",
      TANSU_PUBLIC_URL: "https://tansu.example.org/",
      TANSU_LOG_LEVEL: "debug",
      TANSU_NPM_REGISTRY: "http://verdaccio:4873/npm",
    });
    expect(result).toEqual({
      ok: true,
      config: {
        port: 8123,
        dataDir: "/srv/tansu",
        publicUrl: "https://tansu.example.org",
        logLevel: "debug",
        npmRegistry: "http://verdaccio:4873/npm/",
        trustedHeader: null,
        trustedProxies: [],
        setupCode: null,
        backupCopyDir: null,
        safeMode: false,
        updateCheck: true,
      },
      warnings: [],
    });
  });

  it("treats an empty value as unset", () => {
    const result = parseConfig({ TANSU_PORT: "", TANSU_PUBLIC_URL: "" });
    expect(result.ok && result.config).toMatchObject({ port: 7070, publicUrl: null });
  });

  it("keeps a public URL's path, without its trailing slash", () => {
    const result = parseConfig({ TANSU_PUBLIC_URL: "http://nas.local:7070/tansu/" });
    expect(result.ok && result.config.publicUrl).toBe("http://nas.local:7070/tansu");
  });

  it("keeps a registry's path, with exactly one trailing slash", () => {
    for (const [raw, url] of [
      ["https://registry.npmjs.org", "https://registry.npmjs.org/"],
      ["http://nas.local:4873/npm//", "http://nas.local:4873/npm/"],
    ])
      expect(parseConfig({ TANSU_NPM_REGISTRY: raw })).toMatchObject({ ok: true, config: { npmRegistry: url } });
    expect(errorsOf(parseConfig({ TANSU_NPM_REGISTRY: "https://u:p@registry.example/" }))).toEqual([
      "TANSU_NPM_REGISTRY: must be an http or https URL without credentials, query or fragment",
    ]);
  });

  it("rejects ports that are not whole numbers from 1 to 65535", () => {
    for (const port of ["0", "65536", "-1", "80.5", "8o80", "1e3", " 80", "0x50"]) {
      expect(errorsOf(parseConfig({ TANSU_PORT: port })), port).toEqual([
        "TANSU_PORT: must be a whole number from 1 to 65535",
      ]);
    }
  });

  it("rejects a public URL that is not plain http(s)", () => {
    for (const url of [
      "ftp://example.org",
      "example.org",
      "javascript:alert(1)",
      "https://user:pw@example.org",
      "https://example.org/?a=1",
      "https://example.org/#x",
    ]) {
      expect(errorsOf(parseConfig({ TANSU_PUBLIC_URL: url })), url).toEqual([
        "TANSU_PUBLIC_URL: must be an http or https URL without credentials, query or fragment",
      ]);
    }
  });

  it("rejects an unknown log level and a relative data directory", () => {
    expect(errorsOf(parseConfig({ TANSU_LOG_LEVEL: "verbose", TANSU_DATA_DIR: "data" }))).toEqual([
      "TANSU_DATA_DIR: must be an absolute path",
      "TANSU_LOG_LEVEL: must be one of debug, info, warn, error",
    ]);
  });

  it("warns about TANSU_ names it does not know, and ignores other variables", () => {
    const result = parseConfig({ TANSU_PROT: "8080", HOME: "/root", PATH: "/bin" });
    expect(result).toMatchObject({ ok: true, warnings: ["TANSU_PROT is not a known variable and is ignored"] });
  });

  it("never puts a value in an error or a warning", () => {
    const result = parseConfig({
      TANSU_PORT: SECRET,
      TANSU_DATA_DIR: SECRET,
      TANSU_PUBLIC_URL: SECRET,
      TANSU_LOG_LEVEL: SECRET,
      [`TANSU_${SECRET.toUpperCase()}`]: SECRET,
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain(SECRET);
    expect(errorsOf(result)).toHaveLength(4);
  });
});

describe("resolveFileVariables", () => {
  it("reads TANSU_X_FILE into TANSU_X, trimming one trailing newline", () => {
    const files: Record<string, string> = { "/run/secrets/url": "https://a.example\n", "/run/secrets/level": "warn" };
    const { env, errors } = resolveFileVariables(
      { TANSU_PUBLIC_URL_FILE: "/run/secrets/url", TANSU_LOG_LEVEL_FILE: "/run/secrets/level", OTHER: "x" },
      (path) => files[path] ?? "",
    );
    expect(errors).toEqual([]);
    expect(env).toEqual({ TANSU_PUBLIC_URL: "https://a.example", TANSU_LOG_LEVEL: "warn", OTHER: "x" });
  });

  it("trims a Windows line ending too, but only one", () => {
    const { env } = resolveFileVariables({ TANSU_DATA_DIR_FILE: "/f" }, () => "/data\r\n\n");
    expect(env.TANSU_DATA_DIR).toBe("/data\r\n");
    const { env: crlf } = resolveFileVariables({ TANSU_DATA_DIR_FILE: "/f" }, () => "/data\r\n");
    expect(crlf.TANSU_DATA_DIR).toBe("/data");
  });

  it("refuses a variable set both directly and through a file", () => {
    const { errors } = resolveFileVariables({ TANSU_PORT: "7070", TANSU_PORT_FILE: "/f" }, noFiles);
    expect(errors).toEqual(["TANSU_PORT and TANSU_PORT_FILE are both set: set only one"]);
  });

  it("reports a file it cannot read without naming the path or the cause", () => {
    const { errors } = resolveFileVariables({ TANSU_PUBLIC_URL_FILE: `/run/${SECRET}` }, () => {
      throw new Error(`ENOENT /run/${SECRET}`);
    });
    expect(errors).toEqual(["TANSU_PUBLIC_URL_FILE: the file cannot be read"]);
  });

  it("leaves the _FILE form of an unknown variable alone, so it is warned about", () => {
    const { env } = resolveFileVariables({ TANSU_NOPE_FILE: "/f" }, noFiles);
    expect(env).toEqual({ TANSU_NOPE_FILE: "/f" });
    expect(parseConfig(env)).toMatchObject({ warnings: ["TANSU_NOPE_FILE is not a known variable and is ignored"] });
  });
});

describe("configFromEnvironment", () => {
  it("resolves files, then validates", () => {
    const result = configFromEnvironment({ TANSU_PORT_FILE: "/f" }, () => "9000\n");
    expect(result.ok && result.config.port).toBe(9000);
  });

  it("reports file errors and value errors together", () => {
    const result = configFromEnvironment({ TANSU_PORT: "1", TANSU_PORT_FILE: "/f", TANSU_LOG_LEVEL: "loud" }, noFiles);
    expect(errorsOf(result)).toEqual([
      "TANSU_PORT and TANSU_PORT_FILE are both set: set only one",
      "TANSU_LOG_LEVEL: must be one of debug, info, warn, error",
    ]);
  });
});

describe("the trusted-header mode", () => {
  it("is off by default, and on with a header and its proxies", () => {
    expect(parseConfig({})).toMatchObject({ ok: true, config: { trustedHeader: null } });
    expect(
      parseConfig({ TANSU_TRUSTED_HEADER: "Remote-User", TANSU_TRUSTED_PROXIES: "172.18.0.0/16, ::1,192.0.2.7" }),
    ).toMatchObject({
      ok: true,
      config: { trustedHeader: { header: "remote-user", proxies: ["172.18.0.0/16", "::1/128", "192.0.2.7/32"] } },
    });
  });

  it("lists proxies without a header: they name a visitor's address and never a user", () => {
    expect(parseConfig({ TANSU_TRUSTED_PROXIES: "10.0.0.0/8" })).toMatchObject({
      ok: true,
      config: { trustedHeader: null, trustedProxies: ["10.0.0.0/8"] },
    });
  });

  it("needs its proxies, a header name and good CIDRs", () => {
    const errorsOf = (env: Record<string, string>) => {
      const result = parseConfig(env);
      return result.ok ? [] : result.errors;
    };
    expect(errorsOf({ TANSU_TRUSTED_HEADER: "Remote-User" })).toEqual([
      "TANSU_TRUSTED_HEADER is set without TANSU_TRUSTED_PROXIES: list the proxies that may send it",
    ]);
    for (const proxies of ["10.0.0.0/33", "10.0.0.0/8,", "proxy.local", "*"])
      expect(errorsOf({ TANSU_TRUSTED_HEADER: "Remote-User", TANSU_TRUSTED_PROXIES: proxies }), proxies).toEqual([
        "TANSU_TRUSTED_PROXIES: must be a comma-separated list of IPv4 or IPv6 addresses or CIDR ranges",
      ]);
    expect(errorsOf({ TANSU_TRUSTED_HEADER: "Remote User", TANSU_TRUSTED_PROXIES: "::1" })).toEqual([
      "TANSU_TRUSTED_HEADER: must be an HTTP header name: letters, digits and hyphens",
    ]);
  });
});

describe("safe mode", () => {
  it("is off by default, on with 1, and refuses anything else", () => {
    expect(parseConfig({})).toMatchObject({ ok: true, config: { safeMode: false } });
    expect(parseConfig({ TANSU_SAFE_MODE: "1" })).toMatchObject({ ok: true, config: { safeMode: true } });
    expect(parseConfig({ TANSU_SAFE_MODE: "0" })).toMatchObject({ ok: true, config: { safeMode: false } });
    expect(parseConfig({ TANSU_SAFE_MODE: "yes" })).toEqual({
      ok: false,
      errors: ["TANSU_SAFE_MODE: must be 0 or 1"],
      warnings: [],
    });
  });
});

describe("the setup code", () => {
  it("is off by default, and long enough to be worth asking for", () => {
    expect(parseConfig({ TANSU_SETUP_CODE: "a long code" })).toMatchObject({
      ok: true,
      config: { setupCode: "a long code" },
    });
    expect(parseConfig({ TANSU_SETUP_CODE: "short" })).toMatchObject({
      ok: false,
      errors: ["TANSU_SETUP_CODE: must have 8 to 256 characters"],
    });
  });
});

describe("the second folder for backups", () => {
  it("is an absolute path that neither holds the data directory nor lies in it", () => {
    const config = (copy: string, data = "/data") => parseConfig({ TANSU_BACKUP_COPY_DIR: copy, TANSU_DATA_DIR: data });
    for (const copy of ["/copies", "/database", "/mnt/nas/tansu"])
      expect(config(copy)).toMatchObject({ ok: true, config: { backupCopyDir: copy } });
    for (const copy of ["/", "/data", "/data/", "/data/backups", "/mnt/../data/x", "//data/./y"])
      expect(config(copy), copy).toMatchObject({
        ok: false,
        errors: ["TANSU_BACKUP_COPY_DIR must be outside TANSU_DATA_DIR, and not a parent of it"],
      });
    expect(config("/srv", "/srv/tansu")).toMatchObject({ ok: false });
    expect(config("copies")).toMatchObject({ ok: false, errors: ["TANSU_BACKUP_COPY_DIR: must be an absolute path"] });
  });
});
