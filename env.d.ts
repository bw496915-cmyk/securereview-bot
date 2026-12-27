declare module 'bun:bundle' {
  interface Registry {
    features: 'GSLIVE' | 'GSBUILDER' | 'FANTASY402' | 'MCP_TOOLS' | 'DEBUG_AUDIT';
  }
}

declare module 'bun' {
  interface Env {
    // Paths & canonical seams
    AUDIT_GSLIVE_DIR?: string;
    /** @deprecated Use AUDIT_GSLIVE_DIR. */
    AUDIT_DATA_DIR?: string;
    AUDIT_PPM_DIR?: string;
    /** @deprecated Use AUDIT_PPM_DIR. */
    AUDIT_GSBUILDER_DIR?: string;
    AUDIT_FANTASY402_DIR?: string;
    /** @deprecated Use AUDIT_FANTASY402_DIR. */
    FANTASY402_DIR?: string;
    // Dedicated R2 sidecar snapshots & optional S3-compatible R2 endpoint config
    AUDIT_R2_DIR?: string;
    R2_ENDPOINT?: string;
    S3_ENDPOINT?: string;
    R2_ACCOUNT_ID?: string;
    R2_JURISDICTION?: string;
    R2_BUCKET?: string;
    R2_PUBLIC_URL?: string;
    R2_ACCESS_KEY_ID?: string;
    R2_SECRET_ACCESS_KEY?: string;
    AWS_ACCESS_KEY_ID?: string;
    AWS_SECRET_ACCESS_KEY?: string;
    AUDIT_OUT_DIR?: string;

    // Audit windows, thresholds & Bun.cron schedules
    AUDIT_REPORT_FROM?: string;
    AUDIT_REPORT_TO?: string;
    AUDIT_MIN_TICKETS_FOR_PLAYER?: string;
    AUDIT_MIN_TICKETS_FOR_MARKET?: string;
    AUDIT_AUTO_REFRESH_MS?: string;
    AUTO_REFRESH_CRON?: string;
    CUSTOMER_AUDIT_REFRESH_MS?: string;
    CUSTOMER_AUDIT_REFRESH_CRON?: string;
    F402_REFRESH_CRON?: string;
    AUDIT_TOOLS_LIVE_NETWORK?: string;
    AUDIT_WRITER_BUILD_ID?: string;
    AUDIT_WRITER_BUILD_TS_MS?: string;

    // Fantasy402 / BookDeskOps bridge & Access
    FANTASY402_BRIDGE_URL?: string;
    FANTASY402_BRIDGE_SOURCE?: string;
    FANTASY402_ALLOW_LIVE?: string;
    FANTASY402_REFRESH_MS?: string;
    FANTASY402_CF_ACCESS_CLIENT_ID?: string;
    FANTASY402_CF_ACCESS_CLIENT_SECRET?: string;
    BOOKDESKOPS_AUTH_TOKEN?: string;
    BOOKDESKOPS_CF_ACCESS_CLIENT_ID?: string;
    BOOKDESKOPS_CF_ACCESS_CLIENT_SECRET?: string;
    CF_ACCESS_CLIENT_ID?: string;
    CF_ACCESS_CLIENT_SECRET?: string;

    // Telegram bot & Mini App
    TELEGRAM_BOT_TOKEN?: string;
    TELEGRAM_ALLOWED_CHAT_IDS?: string;
    TELEGRAM_ALERT_CHAT_IDS?: string;
    TELEGRAM_BOT_CACHE_TTL_MS?: string;
    TELEGRAM_MINIAPP_URL?: string;
    /** @deprecated Use MINIAPP_PUBLIC_URL or TELEGRAM_MINIAPP_URL. */
    MINIAPP_URL?: string;
    /** @deprecated Use TELEGRAM_MINIAPP_URL. */
    TELEGRAM_WEBAPP_URL?: string;
    MINIAPP_HOST?: string;
    MINIAPP_PORT?: string;
    MINIAPP_AUTO_TUNNEL?: string;
    MINIAPP_TUNNEL_PROVIDER?: string;
    MINIAPP_PUBLIC_URL?: string;
    MINIAPP_ALLOWED_ORIGIN?: string;
    MINIAPP_API_KEY?: string;
    CLOUDFLARED_PATH?: string;
    BOT_GROUPS_PATH?: string;
    BOT_WATCHLIST_PATH?: string;
    BOT_SUBSCRIBERS_PATH?: string;

    // MCP integrations
    MCP_DEEPWIKI_URL?: string;
    MCP_DEEPWIKI_TOKEN?: string;
    MCP_GITHUB_URL?: string;
    GITHUB_TOKEN?: string;
    GH_TOKEN?: string;
    MCP_GITHUB_TOKEN?: string;
    MCP_CLOUDFLARE_URL?: string;
    CLOUDFLARE_API_TOKEN?: string;
    MCP_CLOUDFLARE_TOKEN?: string;
    CLOUDFLARE_ACCOUNT_ID?: string;
    MCP_CLOUDFLARE_DOCS_URL?: string;
    MCP_BOOKDESKOPS_URL?: string;
    MCP_BOOKDESKOPS_TOKEN?: string;
    MCP_BOOKDESKOPS_PORTAL_URL?: string;
    MCP_BOOKDESKOPS_PORTAL_TOKEN?: string;
    MCP_SERVERS?: string;

    // LinePros Manager Tools credentials & sessions
    GSLIVE_MT_USERNAME?: string;
    GSLIVE_MT_PASSWORD?: string;
    GSLIVE_MT_COOKIE?: string;
    GSLIVE_MT_TOKEN?: string;
    PLIVE_MT_USERNAME?: string;
    PLIVE_MT_PASSWORD?: string;
    PLIVE_MT_COOKIE?: string;
    PLIVE_MT_TOKEN?: string;
    GSBUILDER_MT_USERNAME?: string;
    GSBUILDER_MT_PASSWORD?: string;
    GSBUILDER_MT_COOKIE?: string;
    GSBUILDER_MT_TOKEN?: string;
    PPM_MT_USERNAME?: string;
    PPM_MT_PASSWORD?: string;
    PPM_MT_COOKIE?: string;
    PPM_MT_TOKEN?: string;
    MANAGER_TOOLS_USERNAME?: string;
    MANAGER_TOOLS_PASSWORD?: string;
    MANAGER_TOOLS_SESSION_FILE?: string;

    // Remote Streamable HTTP Audit MCP
    REMOTE_MCP_HOST?: string;
    REMOTE_MCP_PORT?: string;
    REMOTE_MCP_BEARER_TOKENS?: string;
    REMOTE_MCP_TOKEN_FILE?: string;
    REMOTE_MCP_ALLOWED_TOOLS?: string;
    REMOTE_MCP_REQUIRE_CF_ACCESS?: string;
    REMOTE_MCP_ALLOWED_ORIGIN?: string;
  }
}

export {};
