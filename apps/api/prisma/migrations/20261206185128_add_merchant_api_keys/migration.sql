-- CreateTable
CREATE TABLE "api_keys" (
    "id" UUID NOT NULL,
    "merchantUserId" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "keyPrefix" VARCHAR(16) NOT NULL,
    "keyHash" CHAR(64) NOT NULL,
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merchant_api_idempotency_keys" (
    "id" UUID NOT NULL,
    "merchantUserId" UUID NOT NULL,
    "key" VARCHAR(255) NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "responseStatus" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merchant_api_idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_keyPrefix_key" ON "api_keys"("keyPrefix");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_keyHash_key" ON "api_keys"("keyHash");

-- CreateIndex
CREATE INDEX "api_keys_merchantUserId_createdAt_idx" ON "api_keys"("merchantUserId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "merchant_api_idempotency_keys_merchantUserId_key_key" ON "merchant_api_idempotency_keys"("merchantUserId", "key");

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_merchantUserId_fkey" FOREIGN KEY ("merchantUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_api_idempotency_keys" ADD CONSTRAINT "merchant_api_idempotency_keys_merchantUserId_fkey" FOREIGN KEY ("merchantUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
