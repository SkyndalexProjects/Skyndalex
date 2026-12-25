-- CreateTable
CREATE TABLE "economy" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "wallet" BIGINT NOT NULL DEFAULT 0,
    "bank" BIGINT NOT NULL DEFAULT 0,
    "xp" BIGINT NOT NULL DEFAULT 0,
    "level" BIGINT NOT NULL DEFAULT 1,
    "dailyStreak" BIGINT NOT NULL DEFAULT 0,
    "lastDailyAt" TIMESTAMP(3),
    "lastActiveAt" TIMESTAMP(3),
    "dailyClaimedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "economy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "economy_transactions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "type" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "economy_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "economy_userId_key" ON "economy"("userId");

-- CreateIndex
CREATE INDEX "economy_userId_idx" ON "economy"("userId");

-- CreateIndex
CREATE INDEX "economy_level_idx" ON "economy"("level");

-- CreateIndex
CREATE INDEX "economy_xp_idx" ON "economy"("xp");

-- CreateIndex
CREATE INDEX "economy_transactions_userId_idx" ON "economy_transactions"("userId");

-- CreateIndex
CREATE INDEX "economy_transactions_createdAt_idx" ON "economy_transactions"("createdAt");

-- CreateIndex
CREATE INDEX "economy_transactions_type_idx" ON "economy_transactions"("type");
