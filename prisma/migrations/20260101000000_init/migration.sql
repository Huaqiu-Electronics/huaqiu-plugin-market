-- Huaqiu Plugin Market v2 initial schema.

CREATE TYPE "ArtifactType" AS ENUM ('PLUGIN', 'SKILL');
CREATE TYPE "ArtifactStatus" AS ENUM ('ACTIVE', 'WITHDRAWN');
CREATE TYPE "VersionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE "SubmissionStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'WITHDRAWN');
CREATE TYPE "ReviewDecision" AS ENUM ('APPROVE', 'REJECT', 'WITHDRAW', 'REQUEST_CHANGES');

CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "roles" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "User_externalId_key" ON "User"("externalId");

CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Artifact" (
    "id" TEXT NOT NULL,
    "type" "ArtifactType" NOT NULL,
    "name" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "shortDescription" TEXT NOT NULL,
    "longDescription" TEXT,
    "categoryId" TEXT NOT NULL,
    "license" TEXT NOT NULL,
    "licenseName" TEXT,
    "iconUrl" TEXT,
    "repositoryUrl" TEXT,
    "status" "ArtifactStatus" NOT NULL DEFAULT 'ACTIVE',
    "latestPublishedVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Artifact_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Artifact_type_name_key" ON "Artifact"("type", "name");
CREATE INDEX "Artifact_status_categoryId_idx" ON "Artifact"("status", "categoryId");
CREATE INDEX "Artifact_ownerId_idx" ON "Artifact"("ownerId");

CREATE TABLE "ArtifactVersion" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "releaseNotes" TEXT,
    "uploadId" TEXT NOT NULL,
    "artifactUrl" TEXT NOT NULL,
    "packageSize" INTEGER NOT NULL,
    "sha512" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "compatibility" JSONB NOT NULL,
    "source" JSONB,
    "status" "VersionStatus" NOT NULL DEFAULT 'PENDING',
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    CONSTRAINT "ArtifactVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ArtifactVersion_artifactId_version_key" ON "ArtifactVersion"("artifactId", "version");
CREATE INDEX "ArtifactVersion_artifactId_status_idx" ON "ArtifactVersion"("artifactId", "status");

CREATE TABLE "Upload" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "artifactUrl" TEXT NOT NULL,
    "sha512" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'package',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submissionId" TEXT,
    CONSTRAINT "Upload_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Upload_ownerId_idx" ON "Upload"("ownerId");
CREATE INDEX "Upload_submissionId_idx" ON "Upload"("submissionId");

CREATE TABLE "Submission" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT,
    "versionId" TEXT NOT NULL,
    "submitterId" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "status" "SubmissionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Submission_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Submission_status_createdAt_idx" ON "Submission"("status", "createdAt");
CREATE INDEX "Submission_submitterId_idx" ON "Submission"("submitterId");

CREATE TABLE "Review" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "reviewerId" TEXT,
    "decision" "ReviewDecision" NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Review_submissionId_createdAt_idx" ON "Review"("submissionId", "createdAt");

CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AuditEvent_targetType_targetId_createdAt_idx" ON "AuditEvent"("targetType", "targetId", "createdAt");

ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ArtifactVersion" ADD CONSTRAINT "ArtifactVersion_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Upload" ADD CONSTRAINT "Upload_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "Artifact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "ArtifactVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_submitterId_fkey" FOREIGN KEY ("submitterId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Review" ADD CONSTRAINT "Review_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Review" ADD CONSTRAINT "Review_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed categories (PRD §6.1).
INSERT INTO "Category" ("id", "name", "description", "sortOrder", "enabled") VALUES
  ('pcb-design', 'PCB Design', 'PCB design workflows and automation', 1, true),
  ('schematic', 'Schematic', 'Schematic capture and connectivity', 2, true),
  ('pcb-layout', 'PCB Layout', 'Placement, routing and layout utilities', 3, true),
  ('component-mgmt', 'Component Mgmt', 'Component libraries and management', 4, true),
  ('bom', 'BOM', 'Bill of materials tooling', 5, true),
  ('design-review', 'Design Review', 'Design review checklists and review automation', 6, true),
  ('dfm', 'DFM', 'Design for manufacturing checks', 7, true),
  ('manufacturing', 'Manufacturing', 'Manufacturing and fabrication output', 8, true),
  ('tools', 'Tools', 'General engineering tools', 9, true),
  ('ai-agents', 'AI & Agents', 'AI and agent workflows', 10, true),
  ('automation', 'Automation', 'Workflow automation', 11, true),
  ('integration', 'Integration', 'Integrations with other systems', 12, true),
  ('development', 'Development', 'Developer tooling', 13, true),
  ('browser-search', 'Browser & Search', 'Browser and search utilities', 14, true),
  ('memory-context', 'Memory & Context', 'Memory and context management', 15, true),
  ('ui-themes', 'UI & Themes', 'User interface and themes', 16, true),
  ('other', 'Other', 'Other artifacts', 17, true);
