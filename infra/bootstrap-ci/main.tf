terraform {
  required_version = ">= 1.5.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  description = "AWS region — must match the environments' region for state and resources."
  type        = string
  default     = "eu-west-3"
}

variable "github_owner" {
  description = "GitHub user or org that owns the repository (e.g. \"thomas-peyrusaubes\")."
  type        = string
}

variable "github_repo" {
  description = "GitHub repository name (e.g. \"taskflow\")."
  type        = string
}

variable "state_bucket" {
  description = "Name of the S3 bucket holding the Terraform state. Must match backend.tf."
  type        = string
  default     = "taskflow-tfstate"
}

variable "state_lock_table" {
  description = "Name of the DynamoDB table used as Terraform state lock. Must match backend.tf."
  type        = string
  default     = "taskflow-tfstate-lock"
}

# OIDC provider: lets AWS trust signed tokens from GitHub Actions.
# Thumbprint is the SHA-1 fingerprint of the GitHub OIDC root CA, published by GitHub.
resource "aws_iam_openid_connect_provider" "github" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = ["6938fd4d98bab03faadb97b34396831e3780aea1"]
}

# Trust policy: only this repo, and only its pull requests (plan) and its "dev"
# environment (deploy), can assume this role. When a job uses an environment,
# GitHub puts the environment in "sub" instead of the branch. The "sub" condition is the security gate — without it ANY
# repository could assume the role.
data "aws_iam_policy_document" "trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values = [
        "repo:${var.github_owner}/${var.github_repo}:environment:dev",
        "repo:${var.github_owner}/${var.github_repo}:pull_request",
      ]
    }
  }
}

resource "aws_iam_role" "github_actions" {
  name               = "taskflow-github-actions"
  description        = "Role assumed by GitHub Actions to build/deploy TaskFlow."
  assume_role_policy = data.aws_iam_policy_document.trust.json
}

data "aws_caller_identity" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  # Every resource of the dev environment is named with this prefix.
  prefix = "taskflow-dev"
}

# Permissions granted to the CI role, limited to what the pipeline does.
data "aws_iam_policy_document" "permissions" {
  statement {
    sid       = "TerraformStateBucket"
    actions   = ["s3:ListBucket"]
    resources = ["arn:aws:s3:::${var.state_bucket}"]
  }

  statement {
    sid       = "TerraformStateObjects"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["arn:aws:s3:::${var.state_bucket}/*"]
  }

  statement {
    sid = "TerraformStateLock"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:DeleteItem",
      "dynamodb:DescribeTable",
    ]
    resources = ["arn:aws:dynamodb:${var.aws_region}:${local.account_id}:table/${var.state_lock_table}"]
  }

  # Services Terraform manages, in the project's region only. Many of their
  # actions (Describe*, Create*) do not support a narrower resource than "*".
  statement {
    sid = "ProjectServicesInRegion"
    actions = [
      "ec2:*",
      "ecr:*",
      "ecs:*",
      "elasticloadbalancing:*",
      "logs:*",
      "rds:*",
    ]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "aws:RequestedRegion"
      values   = [var.aws_region]
    }
  }

  statement {
    sid       = "ProjectSecrets"
    actions   = ["secretsmanager:*"]
    resources = ["arn:aws:secretsmanager:${var.aws_region}:${local.account_id}:secret:${local.prefix}/*"]
  }

  # IAM: only the two ECS roles of the project. The CI role itself is named
  # "taskflow-github-actions", so it cannot change its own permissions.
  statement {
    sid = "ProjectRoles"
    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:ListRoleTags",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:GetRolePolicy",
      "iam:PutRolePolicy",
      "iam:DeleteRolePolicy",
    ]
    resources = ["arn:aws:iam::${local.account_id}:role/${local.prefix}-*"]
  }

  # The only managed policy that can be attached is the standard ECS one, so
  # the CI cannot attach AdministratorAccess to a role.
  statement {
    sid       = "AttachEcsExecutionPolicyOnly"
    actions   = ["iam:AttachRolePolicy", "iam:DetachRolePolicy"]
    resources = ["arn:aws:iam::${local.account_id}:role/${local.prefix}-*"]
    condition {
      test     = "ArnEquals"
      variable = "iam:PolicyARN"
      values   = ["arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"]
    }
  }

  statement {
    sid       = "PassRolesToEcsTasksOnly"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${local.account_id}:role/${local.prefix}-*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }

  # AWS creates these roles the first time each service is used in an account.
  statement {
    sid       = "ServiceLinkedRoles"
    actions   = ["iam:CreateServiceLinkedRole"]
    resources = ["arn:aws:iam::${local.account_id}:role/aws-service-role/*"]
    condition {
      test     = "StringEquals"
      variable = "iam:AWSServiceName"
      values = [
        "ecs.amazonaws.com",
        "elasticloadbalancing.amazonaws.com",
        "rds.amazonaws.com",
      ]
    }
  }
}

resource "aws_iam_role_policy" "github_actions" {
  name   = "taskflow-github-actions-policy"
  role   = aws_iam_role.github_actions.id
  policy = data.aws_iam_policy_document.permissions.json
}

output "role_arn" {
  description = "ARN of the IAM role to set as AWS_ROLE_ARN in GitHub Actions secrets."
  value       = aws_iam_role.github_actions.arn
}
