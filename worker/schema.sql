-- 投稿（1メッセージ = 1件）
CREATE TABLE IF NOT EXISTS posts (
  message_id TEXT PRIMARY KEY,
  posted_at  INTEGER NOT NULL,   -- UNIXミリ秒
  day        TEXT    NOT NULL,   -- 4:00区切りのJST日付 YYYY-MM-DD
  status     TEXT    NOT NULL,   -- 'pending' | 'done'
  key_hash   TEXT    NOT NULL,   -- 削除キーのSHA-256
  reply_id   TEXT                -- Botの返信メッセージID
);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status, posted_at);
CREATE INDEX IF NOT EXISTS idx_posts_key    ON posts(key_hash);

-- 保存済み画像（実体はKV）
CREATE TABLE IF NOT EXISTS images (
  id           TEXT PRIMARY KEY,  -- KVのキー
  message_id   TEXT NOT NULL,
  content_type TEXT,
  width        INTEGER,
  height       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_images_msg ON images(message_id);

-- 処理位置などの状態
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);
