# QuizArena — Deployment Guide (AWS + Vercel, from Fedora)

> **Who this is for:** you, deploying to AWS for the first time, from Fedora Linux, by hand.
> **Rules this guide follows:** AWS steps use the **AWS Management Console in the browser**, plus **CloudShell** (the `>_` terminal inside the console) for the few things the console won't do on this account type. No AWS CLI on your laptop. Your laptop terminal is only for `ssh`/`scp`, Docker, git and pnpm. The server never gets AWS access keys.
>
> Written 2026-12-19. **Your account uses AWS's new sign-up experience** ([compare](https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html)): you sign in with an AWS Builder ID, resources live in a *project*, your project's region is fixed to **Mumbai (`ap-south-1`)**, and there is no root user to manage. **Do not click "Activate advanced features"**: it can't be undone and needs the Paid plan.
>
> **You need a domain of your own** (from about ₹100 a year). Without one, §5.0 (sslip.io) replaces §5.1 and §8.2, with the limits listed there.
>
>  AWS moves buttons around now and then; if a screen looks different, the **field names** usually stay the same. Search the console's top search bar for the service name.
>
> Throughout: replace `example.com` with your domain, `<gh-user>` with your GitHub username, `<ACCOUNT_ID>` with your 12-digit AWS account ID, `<EIP>` with your Elastic IP.

**How to read the code blocks.** Every block is labelled:

- 🖥️ **My laptop (Fedora)** — run in a terminal on your laptop.
- ☁️ **EC2 server** — run inside an SSH session on the server (your prompt will look like `ubuntu@ip-172-31-…:~$`).
- 🌐 **Browser** — something to paste into a browser's developer console.
- 🟧 **AWS CloudShell** — run in CloudShell in the AWS console. A new account may show *"account verification is in progress"* for up to two days: wait, then **Actions → Delete** the environment and open it again.

The two terminals look alike. **Check your prompt before pasting.** The server runs bash, Fedora bash or zsh; the 🖥️ blocks work in both.

On the server, `docker compose`, `./deploy.sh` and `.env` only work in the folder of the stack. A new SSH session starts in your home folder, so run `cd /opt/quizarena` first. The blocks that need it start with that line.

Every step has: **What & why**, **Do it**, **Check it worked**. Steps that cost money are marked 💰 with the approximate monthly cost.

---

## Contents

0. [Prerequisites, costs, and the Free plan end date](#0-prerequisites-costs-and-the-free-plan-end-date)
1. [Account safety](#1-account-safety)
2. [ECR and GitHub Actions](#2-ecr-container-registry-and-github-actions)
3. [EC2 instance](#3-ec2-instance)
4. [Server setup](#4-server-setup)
5. [Domain and HTTPS](#5-domain-and-https)
6. [MongoDB Atlas](#6-mongodb-atlas) · [6b. Resend (email)](#6b-resend-email)
7. [First deploy](#7-first-deploy)
8. [Vercel (frontend)](#8-vercel-frontend)
9. [Updating and rolling back](#9-updating-and-rolling-back)
10. [Operations](#10-operations)
11. [Load test day](#11-load-test-day)
12. [Troubleshooting top 10](#12-troubleshooting-top-10)
13. [Teardown checklist](#13-teardown-checklist-end-of-the-6-months)
14. [Things I should be able to explain in an interview](#14-things-i-should-be-able-to-explain-in-an-interview)

---

## 0. Prerequisites, costs, and the Free plan end date

### ⚠️ The date that matters

Your AWS account was created on **2026-12-19** on the **Free plan**. Per [AWS: Free Tier in the new experience](https://docs.aws.amazon.com/accounts/latest/reference/bcm-lite-free-tier.html):

- The Free plan **ends after 6 months or when your credits are used up, whichever comes first** → on or before **~2027-06-19**.
- To keep running after that you have to [upgrade to the Paid plan](https://docs.aws.amazon.com/accounts/latest/reference/upgrade-account.html). Decide, and export your data, **before** that date; don't rely on getting anything back afterwards.
- On the Free plan you are **not charged**: the risk isn't a bill, it's the plan ending early if credits run out. That's why we still set budgets.
- Upgrading to the Paid plan and activating advanced features are both **one-way**. This guide does neither.

➡️ **Put a calendar reminder for 2027-06-01:** "QuizArena: decide upgrade or teardown (DEPLOYMENT.md §13)".

### Cost table

| Item | Price (ap-south-1) | Our usage | Monthly |
|---|---|---|---|
| EC2 t4g.small | $0.0112/h on-demand ([AWS price list, Mumbai](https://aws.amazon.com/ec2/pricing/on-demand/)) — **free for 750 h/month until 2027-12-31** under the T4g free trial for all customers, Mumbai included ([EC2 FAQ](https://aws.amazon.com/ec2/faqs/#t4g-instances), [T4g page](https://aws.amazon.com/ec2/instance-types/t4/)) | 1 instance, 24/7 (≈ 730 h) | **$0** (worst case without trial: $8.18) |
| Surplus CPU credits | billed even during the trial **if** the instance runs in "unlimited" mode | we launch in **standard** mode | **$0** |
| Public IPv4 / Elastic IP | $0.005 per IP-hour, attached or idle ([AWS blog](https://aws.amazon.com/blogs/aws/new-aws-public-ipv4-address-charge-public-ip-insights/)) | 1 address | **$3.65** |
| EBS gp3 root volume | ≈ $0.0912/GB-month in Mumbai (confirm on [EBS pricing](https://aws.amazon.com/ebs/pricing/), choose the Mumbai region in the table); Free Tier lists 30 GB of EBS storage | 20 GB | **$0 – $1.82** |
| ECR storage | $0.10/GB-month | ≤ 5 images, layers shared ≈ 0.3 GB | **≈ $0.03** |
| Data transfer out to internet | first 100 GB/month free across AWS | well under 1 GB normally; load test ≈ tens of MB | **$0** |
| CloudWatch basic metrics, ≤ 10 alarms, SNS email | free tier | 2 alarms | **$0** |
| AWS Budgets | budgets that only alert are free | 2 budgets | **$0** |
| Vercel Hobby · Atlas free cluster · Resend free plan | free | | **$0** |
| Domain (Porkbun/Cloudflare, not AWS) | ≈ ₹100–900/year | 1 domain | outside AWS |
| **Total (AWS)** | | | **≈ $3.7 – $5.5/month** |
| **6-month total** | | | **≈ $22 – $33** (worst case, no trial and no EBS free tier: ≈ $82) |

Your credits: $100 on sign-up, plus up to $100 more for [completing activities](https://docs.aws.amazon.com/accounts/latest/reference/bcm-lite-free-tier-credits.html) (setting up a budget and launching an EC2 instance are typical ones). See them in [AWS Settings](https://settings.aws.com) → **Billing**. Check after the first week that the instance really costs $0.

### Accounts you need

- AWS account (done: new sign-up experience), with MFA on your sign-in.
- GitHub account; the repo will be **public** (needed for the free arm64 runners).
- Vercel account (sign in with GitHub).
- MongoDB Atlas account.
- Resend account.
- A domain from **Porkbun** or **Cloudflare Registrar** (see PLAN.md D21 for why not Route 53).

### Laptop tools (Fedora 44)

**What & why:** Node 24 + pnpm to build and test locally; Docker Engine (not Podman, not Docker Desktop) for local Redis/Mongo and to test the production compose file; `bind-utils` for `dig`; `jq` for reading JSON.

> I noticed your laptop has a Docker CLI in `/usr/local/bin` and a `desktop-linux` context (Docker Desktop). Docker Desktop runs containers inside a VM, which behaves differently from the server (networking, file permissions, SELinux). The brief asks for Docker Engine from Docker's Fedora repo; use the `default` context. If you'd rather keep Docker Desktop, tell me and I'll note the differences.

🖥️ **My laptop (Fedora)**
```bash
# Node 24 LTS (Fedora ships versioned Node packages; -bin makes `node`/`npm` point at 24)
sudo dnf install --allowerasing nodejs24 nodejs24-bin nodejs24-npm-bin
# pnpm, installed into your home directory (no sudo for global npm installs)
npm config set prefix ~/.local
npm install --global pnpm@10
# DNS and JSON tools
sudo dnf install bind-utils jq

# Docker Engine from Docker's official Fedora repository
sudo dnf remove docker docker-client docker-client-latest docker-common docker-latest \
  docker-latest-logrotate docker-logrotate docker-selinux docker-engine-selinux docker-engine podman-docker
sudo dnf install dnf-plugins-core
sudo dnf config-manager addrepo --from-repofile=https://download.docker.com/linux/fedora/docker-ce.repo
sudo dnf install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"      # log out and back in after this
docker context use default
```

**Check it worked**
🖥️ **My laptop (Fedora)**
```bash
node -v            # v24.x.x
pnpm -v            # 10.x.x
docker run --rm hello-world   # prints "Hello from Docker!"
docker compose version        # Docker Compose version v2.x or v5.x
```

**SELinux note:** our local `docker-compose.yml` uses **named volumes** for Redis and Mongo, which need no SELinux labels. If you ever bind-mount a folder from your home directory into a container, add `:Z` (private) or `:z` (shared) to the mount, e.g. `./data:/data:Z`, or the container gets "permission denied".

---

## 1. Account safety

Do this section **before creating anything else**. Your account has **no root user** and IAM users can't sign in to the console ([compare access management](https://docs.aws.amazon.com/accounts/latest/reference/sign-up-for-aws.html#compare-access-management)), so you work signed in with your AWS Builder ID.

### 1.1 Protect your sign-in with MFA

**What & why:** your Builder ID owns everything in the account. Whoever can sign in as you has full control.

**Do it**
- If you signed up with **email and password**: [AWS Settings](https://settings.aws.com) → **Manage security and sign-in** → **Security** → **Register device** → **Security key** (or passkey) or **Authenticator app**. Register two if you can: losing all of them locks you out ([AWS: MFA](https://docs.aws.amazon.com/accounts/latest/reference/register-mfa-devices.html)).
- If you used **Continue with Google / GitHub / Apple / Amazon**: turn on two-step verification in that account instead.

Do **not** create IAM users or access keys for yourself.

**Check it worked:** sign out, sign in from a private window, and you're asked for the second factor.

### 1.2 Check your region: Asia Pacific (Mumbai) `ap-south-1`

**What & why:** AWS assigns a project's region at sign-up and you can't change it. Mumbai is the closest to your users in India. AWS's [region table](https://docs.aws.amazon.com/accounts/latest/reference/project-regions.html) lists India under Sydney, so trust what your own account shows, not the table.

**Do it:** [AWS Settings](https://settings.aws.com) → **Project** → **Overview** → **Additional info** → **Region**.

**Check it worked:** the region is **ap-south-1**.

⚠️ **Which account ID?** That panel shows the **Management account ID**. Don't use it. `<ACCOUNT_ID>` in this guide is your **project's** account ID: the 12 digits at the start of your ECR repository URI (§2.1), also in the console's top-right account menu.

### 1.3 Budgets, with credits excluded

**What & why:** by default AWS Budgets counts **credits as negative cost**, so your spend shows as $0 while credits quietly drain. We create budgets on costs **with credits and refunds excluded**, so they show real usage. One alert at **$1** ("something is costing money") and one at your **$25** monthly limit. (Creating a budget also counts as one of the credit-earning activities.)

**Do it** — budget 1, the $25 cap:
1. Console search → **Billing and Cost Management** → left menu **Budgets** → **Create budget**. (The new experience is still rolling out, so a screen or option may differ. If you can't untick Credits, create the budget anyway and check real usage in Cost Explorer.)
2. **Budget setup:** **Customize (advanced)** → **Budget types:** **Cost budget** → **Next**.
3. **Budget name:** `monthly-real-cost-25`. **Period:** Monthly. **Budget renewal type:** Recurring budget. **Start month:** current. **Budgeting method:** Fixed. **Enter your budgeted amount:** `25`.
4. **Budget scope:** **All AWS services (Recommended)**.
5. Open **Advanced options** (in the scope section) → under the charge types / "aggregate costs" options, **untick `Credits` and `Refunds`** (leave the rest ticked). This is the important click.
6. **Next** → **Add an alert threshold:**
   - Threshold `80` % of budgeted amount, Trigger **Actual**, Email recipients: your email.
   - **Add an alert threshold** again: `100` %, Trigger **Forecasted**, your email.
7. **Next** → (skip actions) **Next** → **Create budget**.

Budget 2, the $1 tripwire: repeat with name `monthly-real-cost-1`, amount `1`, **Credits and Refunds unticked**, one alert at `100` % **Actual**.

**Check it worked:** **Budgets** lists both. Click one → **Budget scope** / details shows charge types **excluding Credits and Refunds**. Within ~24 h, "Current vs. budgeted" will show a small non-zero number (e.g. a few cents for the IPv4 address) once resources exist — **if it stays at exactly $0 for days while resources run, the credits filter didn't save; edit the budget.**

Also useful: **Billing and Cost Management → Cost Explorer** → right panel **Filters → Charge type → Exclude → Credit** to see real usage per service.

### 1.4 Free Tier usage alerts

**What & why:** AWS emails you when a service nears its free tier limit (e.g. 85% of the 750 free t4g.small hours).

**Do it:** **Billing and Cost Management** → left menu **Billing preferences** → **Alert preferences** → **Edit** → tick **Receive AWS Free Tier alerts** → your email → **Update**. If your console has no **Billing preferences** page, skip this: the budgets above cover it.

**Check it worked:** the panel shows Free Tier alerts **On**. Also open [AWS Settings](https://settings.aws.com) → **Billing**: note your remaining credits and the date your Free plan ends (it should be about 2027-06-19).

---

## 2. ECR (container registry) and GitHub Actions

**What & why:** GitHub Actions builds the server's Docker image (arm64, for Graviton) and pushes it to **Amazon ECR**, a private image registry in your account. The EC2 server later pulls images from it. We want GitHub to push **without storing AWS keys in GitHub** → **OIDC** (explained below).

> Prerequisite: the GitHub repo exists and Phase 1 code (Dockerfile + `.github/workflows/release.yml`) is pushed. If not, do 2.1–2.3 now and 2.4–2.5 after pushing.

### 2.1 Create the repository 💰 ≈ $0.03/month

**Do it**
1. Console search → **Elastic Container Registry** (ECR). Region: **Mumbai**.
2. Left menu **Private registry → Repositories** → **Create repository**.
3. **Repository name:** `quizarena-server` (the full URI shown will be `<ACCOUNT_ID>.dkr.ecr.ap-south-1.amazonaws.com/quizarena-server`).
4. **Image tag mutability:** **Immutable** — a tag (our git SHA) can never be overwritten, so "what's deployed" is always unambiguous. (This is why we don't use a `latest` tag.)
5. **Encryption:** AES-256 (default).
6. **Image scanning** (if shown on this page; otherwise under **Private registry → Features & settings → Scanning**): **Basic scanning, scan on push** — free CVE scan of each image.
7. **Create**.

**Check it worked:** the repository appears in the list with its URI. Copy the URI somewhere; you need `<ACCOUNT_ID>` from it.

### 2.2 Lifecycle policy: keep only the last 5 images

**What & why:** every push to `main` adds an image. Storage is cheap but not free, and old images are clutter. A lifecycle rule deletes all but the newest 5 automatically (5 gives you plenty of rollback room).

**Do it**
1. **Repositories** → click `quizarena-server` → left menu (under the repository) **Lifecycle policy** → **Create rule**.
2. **Rule priority:** `1`. **Rule description:** `keep last 5 images`.
3. **Image status:** **Any**.
4. **Match criteria:** **Image count more than** `5`.
5. **Save**.

**Check it worked:** the lifecycle policy page shows the rule. (Optional: **Edit test rules → Save and run test** shows which images would be deleted — none yet.)

### 2.3 Let GitHub push to ECR — OIDC role (recommended)

**What & why — two options:**

| | Long-lived access keys | **GitHub OIDC role (we use this)** |
|---|---|---|
| How | Create an IAM user with an access key; paste key + secret into GitHub secrets | GitHub gives each workflow run a short-lived signed token (JWT) proving "I'm repo X, branch Y"; AWS trusts GitHub's identity provider and swaps that token for temporary credentials (~1 h) |
| Secret stored in GitHub | yes, forever valid until rotated | **none** |
| If leaked | attacker has push access until you notice | token is useless after minutes and only for that repo/branch |
| Setup | 5 min | 10 min |

**Do it** — part A, tell AWS to trust GitHub. The console's **IAM → Identity providers** page says *Feature unavailable* on this account type, so use CloudShell:

🟧 **AWS CloudShell**
```bash
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com
aws iam list-open-id-connect-providers   # must list token.actions.githubusercontent.com
```
AWS's [published Free plan policy](https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html) blocks SAML providers but not OIDC ones. If you still get `AccessDenied`, stop: don't activate advanced features or switch to access keys without deciding that first.

Part B, the role GitHub will assume:
1. **IAM** → **Roles** → **Create role**.
2. **Trusted entity type:** **Web identity**.
3. **Identity provider:** `token.actions.githubusercontent.com`. **Audience:** `sts.amazonaws.com`.
4. **GitHub organization:** `<gh-user>` (your username). **GitHub repository:** `quizArena`. **GitHub branch:** `main`. → **Next**.
5. Permissions page: attach nothing → **Next**.
6. **Role name:** `github-actions-ecr-push`. Description: `GitHub Actions on <gh-user>/quizArena main pushes images to ECR`. **Create role**.
7. Open the role → **Permissions** tab → **Add permissions → Create inline policy** → **JSON** tab → paste (replace `<ACCOUNT_ID>`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "GetLoginToken",
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    },
    {
      "Sid": "PushToOneRepo",
      "Effect": "Allow",
      "Action": [
        "ecr:BatchCheckLayerAvailability",
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload",
        "ecr:PutImage"
      ],
      "Resource": "arn:aws:ecr:ap-south-1:<ACCOUNT_ID>:repository/quizarena-server"
    }
  ]
}
```
8. **Next** → **Policy name:** `ecr-push-quizarena-server` → **Create policy**.

**If the Create role wizard doesn't offer the GitHub provider**, create the role and its policy in CloudShell instead (this replaces steps 1–9 of part B). The heredocs are deliberately **not** quoted, so the shell fills in your values:

🟧 **AWS CloudShell**
```bash
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
SUB=$(curl -s https://api.github.com/repos/<gh-user>/quizArena | jq -r '"repo:\(.owner.login)@\(.owner.id)/\(.name)@\(.id):ref:refs/heads/main"')
echo "$ACCOUNT"; echo "$SUB"     # both must be filled in before you continue

cat > trust.json <<EOF
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::${ACCOUNT}:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": { "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "${SUB}"
    }}
  }]
}
EOF
aws iam create-role --role-name github-actions-ecr-push --assume-role-policy-document file://trust.json
```
Then attach the permissions with the same policy as step 7 above, saved as `push.json`:
`aws iam put-role-policy --role-name github-actions-ecr-push --policy-name ecr-push-quizarena-server --policy-document file://push.json`.
Check: `aws iam get-role --role-name github-actions-ecr-push --query 'Role.AssumeRolePolicyDocument'` shows no `<...>` placeholders.

Why `GetAuthorizationToken` has `Resource: "*"`: that action isn't tied to a repository (it logs into the whole registry); everything else is limited to one repo.

9. **Fix the trust policy's `sub` for a new repository.** Repositories created after 15 July 2026 identify themselves with numeric IDs as well as names ([GitHub changelog](https://github.blog/changelog/2026-04-23-immutable-subject-claims-for-github-actions-oidc-tokens)): `repo:<gh-user>@<OWNER_ID>/quizArena@<REPO_ID>:ref:refs/heads/main`. The name-only value the console just generated will **not** match. The repo must exist on GitHub first. Get the two IDs:

🖥️ **My laptop (Fedora)**
```bash
curl -s https://api.github.com/repos/<gh-user>/quizArena | jq -r '"OWNER_ID=\(.owner.id)  REPO_ID=\(.id)"'
```
Then: role → **Trust relationships** → **Edit trust policy** → replace the whole `Condition` block with (fill in the three placeholders) → **Update policy**:
```json
"Condition": {
  "StringEquals": {
    "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
    "token.actions.githubusercontent.com:sub": "repo:<gh-user>@<OWNER_ID>/quizArena@<REPO_ID>:ref:refs/heads/main"
  }
}
```
`<gh-user>` and the repository name `quizArena` are case-sensitive: write them exactly as GitHub shows them.

**Check it worked:** the **Trust relationships** tab shows the condition above. Only `main` on your repo can assume the role — a fork or a PR branch can't push images, and a deleted-and-recreated repo with the same name can't either (its IDs differ). If the workflow later fails with `Not authorized to perform sts:AssumeRoleWithWebIdentity`, open **CloudTrail → Event history**, filter by event name `AssumeRoleWithWebIdentity`, and compare the event's `userName` (the `sub` GitHub actually sent) with your policy. Copy the role **ARN** (`arn:aws:iam::<ACCOUNT_ID>:role/github-actions-ecr-push`).

### 2.4 Tell the workflow about the role

**Do it** (GitHub, in the browser): repo → **Settings → Secrets and variables → Actions → Variables** tab → **New repository variable**, three times:

| Name | Value |
|---|---|
| `AWS_ROLE_ARN` | `arn:aws:iam::<ACCOUNT_ID>:role/github-actions-ecr-push` |
| `AWS_REGION` | `ap-south-1` |
| `ECR_REPOSITORY` | `quizarena-server` |

These are **variables, not secrets** — none of them grants access by itself.

### 2.5 First image

**Do it:** push to `main`, or run the workflow by hand: **Actions → release → Run workflow** (on `main`). It runs automatically only after a successful `CI` run for a push to your repository. Because tags are immutable, running it again for a commit that already has an image fails at the push step; that is expected.

**Check it worked**
- GitHub → **Actions** → the `release` run is green; the log of the "Configure AWS credentials" step shows it assumed `github-actions-ecr-push`.
- ECR → `quizarena-server` → **Images** shows one image whose tag is the full commit SHA; **Scan status** shows complete.
- 🖥️ **My laptop (Fedora)** `git rev-parse HEAD` prints the same SHA.

---

## 3. EC2 instance

### 3.1 Key pair

**What & why:** SSH logs in with a key pair, not a password. AWS keeps the public half; you download the private half **once**.

**Do it:** **EC2** → left menu **Network & Security → Key Pairs** → **Create key pair** → **Name:** `quizarena-key` → **Key pair type:** **ED25519** → **Private key file format:** **.pem** → **Create key pair**. The browser downloads `quizarena-key.pem`.

🖥️ **My laptop (Fedora)**
```bash
mkdir -p ~/.ssh && chmod 700 ~/.ssh
mv ~/Downloads/quizarena-key.pem ~/.ssh/
chmod 400 ~/.ssh/quizarena-key.pem      # ssh refuses keys others can read
restorecon -Rv ~/.ssh                   # reset SELinux labels after moving from Downloads
```

**Keep the key out of the repo:** it lives in `~/.ssh`, never in the project folder. The repo's `.gitignore` also ignores `*.pem` as a safety net. Store a backup copy in your password manager (as a secure note/attachment).

**Check it worked:** `ls -l ~/.ssh/quizarena-key.pem` → `-r--------`.

### 3.2 Security group (the firewall)

**What & why:** a security group is a stateful firewall in front of the instance. We open:
- **22 (SSH)** — only from **your** current IP. Bots scan port 22 all day.
- **80 (HTTP)** — from anywhere: Let's Encrypt connects here to prove you own the domain, and Caddy redirects HTTP → HTTPS.
- **443 (HTTPS + WSS)** — from anywhere: the API and WebSockets.

Redis and the Node servers are **not** opened: they're only reachable inside Docker's private network.

**Do it:** **EC2 → Network & Security → Security Groups** → **Create security group**:
- **Name:** `quizarena-sg` · **Description:** `QuizArena: SSH from me, HTTP/HTTPS from all` · **VPC:** the default VPC.
- **Inbound rules → Add rule**:

| Type | Port | Source | Description |
|---|---|---|---|
| SSH | 22 | **My IP** | laptop |
| HTTP | 80 | Anywhere-IPv4 (`0.0.0.0/0`) | ACME + redirect |
| HTTP | 80 | Anywhere-IPv6 (`::/0`) | |
| HTTPS | 443 | Anywhere-IPv4 | API + WSS |
| HTTPS | 443 | Anywhere-IPv6 | |

- **Outbound:** leave the default (all traffic) — the server must reach ECR, Atlas, Resend, Let's Encrypt and Ubuntu's update mirrors.
- **Create security group**.

**Check it worked:** the group's **Inbound rules** tab shows 5 rules; SSH source is `<your-ip>/32`.

> Home internet IPs in India often change. If SSH suddenly times out later, see §12 (1).

### 3.3 IAM role for the instance (ECR pull)

**What & why:** the server needs to pull images from ECR. Instead of putting keys on the server, we attach an **instance role**: EC2 gives the instance temporary credentials through its metadata service, rotated automatically.

**Do it:** **IAM → Roles → Create role** → **Trusted entity type:** **AWS service** → **Use case:** **EC2** → **Next** → search and tick **AmazonEC2ContainerRegistryPullOnly** (read-only, pull only) → **Next** → **Role name:** `quizarena-ec2-ecr-pull` → **Create role**.

**Check it worked:** the role exists, trusted entity `ec2.amazonaws.com`, one policy attached. (The console creates a matching *instance profile* with the same name automatically.)

### 3.4 Launch the instance 💰 $0 under the T4g free trial (else ≈ $8/month)

**Do it:** **EC2 → Instances → Launch instances**:

| Field | Value | Why |
|---|---|---|
| **Name** | `quizarena-prod` | |
| **Application and OS Images** | Quick Start → **Ubuntu** → **Ubuntu Server 24.04 LTS (HVM), SSD Volume Type** → **Architecture: 64-bit (Arm)** | Arm = Graviton; t4g only runs Arm images. PLAN.md D18 explains Ubuntu |
| **Instance type** | **t4g.small** (2 vCPU, 2 GiB) | covered by the free trial until 2027-12-31 |
| **Key pair** | `quizarena-key` | |
| **Network settings → Edit** | VPC: default · Subnet: No preference · **Auto-assign public IP: Enable** · **Select existing security group:** `quizarena-sg` | the auto IP is replaced by the Elastic IP in 3.5 |
| **Configure storage** | **20** GiB **gp3** | OS + Docker images + logs; gp3 is cheaper and faster than gp2 |
| **Advanced details → IAM instance profile** | `quizarena-ec2-ecr-pull` | ECR pulls without keys |
| **Advanced details → Termination protection** | **Enable** | stops an accidental "Terminate" click |
| **Advanced details → Credit specification** | **Standard** | ⚠️ T4g defaults to *Unlimited*, which bills surplus CPU credits **even during the free trial**. Standard throttles instead of billing |
| **Advanced details → Metadata version** | **V2 only (token required)** | IMDSv2 protects the instance-role credentials from SSRF-style attacks |

Leave everything else as default → **Launch instance**.

**Check it worked:** **Instances** → `quizarena-prod` → **Instance state: Running**, **Status check: 2/2 checks passed** (takes ~2 min). On the **Details** tab: Platform Ubuntu, Architecture **arm64**, IAM Role `quizarena-ec2-ecr-pull`. Under **Actions → Instance settings → Change credit specification** it shows **Unlimited: unchecked**. (Launching an instance is also a credit-earning activity; check **Billing → Credits** later.)

### 3.5 Elastic IP 💰 $3.65/month

**What & why:** a normal public IP changes every time the instance stops and starts; your DNS record would break. An Elastic IP stays yours until you release it. It costs the same $0.005/hour as any public IPv4 — **also while the instance is stopped** — so release it during teardown.

**Do it:** **EC2 → Network & Security → Elastic IPs** → **Allocate Elastic IP address** → **Network border group:** `ap-south-1` → **Public IPv4 address pool:** Amazon's pool → **Allocate**. Select the new address → **Actions → Associate Elastic IP address** → **Resource type:** Instance → **Instance:** `quizarena-prod` → **Associate**. Optional: tag it `Name = quizarena-eip`.

**Check it worked:** **Instances** → `quizarena-prod` → **Public IPv4 address** equals the Elastic IP. Write it down as `<EIP>`.

### 3.6 SSH from Fedora

🖥️ **My laptop (Fedora)** — add a shortcut so you can type `ssh quizarena`:
```bash
cat >> ~/.ssh/config <<'EOF'

Host quizarena
    HostName <EIP>
    User ubuntu
    IdentityFile ~/.ssh/quizarena-key.pem
    IdentitiesOnly yes
    ServerAliveInterval 30
EOF
chmod 600 ~/.ssh/config
ssh quizarena
```
First connection asks "Are you sure you want to continue connecting?" → `yes` (this saves the server's host key; if it ever changes unexpectedly, ssh will warn you).

**Check it worked:** prompt becomes `ubuntu@ip-172-31-xx-xx:~$`.

☁️ **EC2 server**
```bash
uname -m        # aarch64
lsb_release -d  # Ubuntu 24.04.x LTS
```

---

## 4. Server setup

All commands in this section run on the server.

### 4.1 Updates

☁️ **EC2 server**
```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo reboot          # if a new kernel was installed; reconnect after ~30 s with: ssh quizarena
```
**Check it worked:** `apt list --upgradable 2>/dev/null | wc -l` → `1` (just the header line).

### 4.2 Docker Engine + Compose plugin (from Docker's official repo)

**What & why:** same vendor packages as your laptop; Compose plugin included, so `docker compose` works.

☁️ **EC2 server**
```bash
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker ubuntu
exit     # log out so the group change applies
```
🖥️ **My laptop (Fedora)** `ssh quizarena`

**Check it worked** ☁️ **EC2 server**
```bash
docker run --rm hello-world    # "Hello from Docker!" — note: no sudo needed
docker compose version
docker info --format '{{.Architecture}}'   # aarch64
```

### 4.3 Docker log rotation

**What & why:** Docker keeps container logs forever by default. On a 20 GB disk, a chatty container fills it within weeks. Cap each container at 3 × 10 MB.

☁️ **EC2 server**
```bash
sudo tee /etc/docker/daemon.json > /dev/null <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
EOF
sudo systemctl restart docker
```
**Check it worked:** `docker info --format '{{.LoggingDriver}}'` → `json-file`. (Applies to containers created after this point — which is all of ours.)

### 4.4 Swap file

**What & why:** 2 GB RAM is tight for two Node processes + Redis + Caddy. A 2 GB swap file stops the kernel's OOM killer from killing a container during a short spike. `swappiness=10` means "use swap only when really needed" — swap is a safety net, not extra RAM.

☁️ **EC2 server**
```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swappiness.conf
sudo sysctl --system > /dev/null
```
**Check it worked:** `free -h` → a `Swap:` line with `2.0Gi` total. `cat /proc/sys/vm/swappiness` → `10`.

### 4.5 Firewall: why we rely on the security group (and not ufw)

**What & why:** the AWS security group already blocks everything except 22/80/443, before traffic reaches the instance. Adding `ufw` on top is a common trap with Docker: Docker writes its own iptables rules for published ports, which **bypass ufw**, so ufw gives a false sense of security. Our design avoids the problem: only Caddy publishes ports (80/443); Redis and the Node servers publish **nothing** and are only reachable on Docker's internal network.

**Do it:** nothing to install. Confirm SSH password login is off (Ubuntu's EC2 images ship with key-only login):

☁️ **EC2 server**
```bash
sudo sshd -T | grep -E '^(passwordauthentication|permitrootlogin)'
```
**Check it worked:** `passwordauthentication no` and `permitrootlogin without-password` (or `no`).

Later, after §7: `sudo ss -tlnp` should show only `:22`, `:80`, `:443` listening on public addresses.

### 4.6 Automatic security updates

**What & why:** Ubuntu's `unattended-upgrades` installs **security** updates daily by itself. We leave **automatic reboots off** — a reboot in the middle of a live game would be worse than waiting. You'll reboot by hand during the weekly check (§10) when `/var/run/reboot-required` exists.

☁️ **EC2 server**
```bash
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
cat /etc/apt/apt.conf.d/20auto-upgrades
```
**Check it worked:** the file contains
```
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
```
and `systemctl status unattended-upgrades --no-pager` shows **active**. Dry run: `sudo unattended-upgrade --dry-run --debug 2>&1 | tail -5` ends without errors.

Note: Docker packages come from Docker's repo, which isn't in the security-only list. Upgrade Docker deliberately during the weekly check with `sudo apt-get upgrade`.

### 4.7 Time sync

**What & why:** TLS certificates, JWT expiry and log timestamps all need a correct clock. (The game clock itself uses Redis `TIME`, but Redis reads this machine's clock.) AWS provides a local time server at `169.254.169.123` on every instance.

☁️ **EC2 server**
```bash
sudo apt-get install -y chrony
grep -q 169.254.169.123 /etc/chrony/chrony.conf || \
  echo 'server 169.254.169.123 prefer iburst minpoll 4 maxpoll 4' | sudo tee -a /etc/chrony/chrony.conf
sudo systemctl restart chrony
```
**Check it worked:** `chronyc sources` → a line starting `^*` with `169.254.169.123` (the `*` means "currently synced to this"). `timedatectl` → `System clock synchronized: yes`.

### 4.8 ECR login helper

**What & why:** lets Docker pull from ECR using the **instance role** — no AWS CLI, no stored keys, no 12-hour login token to renew (PLAN.md D20).

☁️ **EC2 server** (replace `<ACCOUNT_ID>`)
```bash
sudo apt-get install -y amazon-ecr-credential-helper
mkdir -p ~/.docker
cat > ~/.docker/config.json <<'EOF'
{
  "credHelpers": {
    "<ACCOUNT_ID>.dkr.ecr.ap-south-1.amazonaws.com": "ecr-login"
  }
}
EOF
```
**Check it worked** (needs the image from §2.5; replace `<SHA>`):
```bash
docker pull <ACCOUNT_ID>.dkr.ecr.ap-south-1.amazonaws.com/quizarena-server:<SHA>
docker image inspect --format '{{.Architecture}}' <ACCOUNT_ID>.dkr.ecr.ap-south-1.amazonaws.com/quizarena-server:<SHA>
# arm64
```
If the pull says `no basic auth credentials` or `AccessDenied`, see §12 (3).

### 4.9 App folder

☁️ **EC2 server**
```bash
sudo mkdir -p /opt/quizarena
sudo chown ubuntu:ubuntu /opt/quizarena
```

---

## 5. Domain and HTTPS

### 5.0 Without a domain: sslip.io (optional)

**With your own domain, go on to §5.1.** QuizArena started on sslip.io and moved to its own domain on 2026-12-29. This section is for someone who has none.

**What & why:** sslip.io is a free DNS service: any name like `13-233-45-67.sslip.io` resolves to `13.233.45.67`. No account, no setup — it's a real hostname, so Caddy can get a real certificate (PLAN.md D10 interim). Your API hostname is your Elastic IP with dots replaced by dashes.

**What does not work this way:** the site (`vercel.app`) and the API (`sslip.io`) are unrelated domains, so Safari, every browser on an iPhone and Chrome Incognito block the login cookies of hosts. Players need no login and are not affected. Resend can only email your own address.

**Do it:** nothing to create. In §5.2 set `API_DOMAIN=<eip-with-dashes>.sslip.io`, `CORS_ORIGIN=https://<your-project>.vercel.app` (the production URL from §8.1. You don't have it yet at §5.2, and the server refuses to start with an empty `CORS_ORIGIN`, so put `https://placeholder.vercel.app` for now; after §8.1 set the real URL and run `cd /opt/quizarena && docker compose up -d server-1 server-2`), `APP_URL` the same, and `COOKIE_SAMESITE=none`. Wherever this guide says `api.example.com`, use the sslip.io name; skip §5.1 and §8.2.

**Check it worked** 🖥️ **My laptop (Fedora)** `dig +short <eip-with-dashes>.sslip.io` → `<EIP>`.

**Switching to your own domain later** (≈ 1 hour): do §5.1 (A record `api`) → on the server set `API_DOMAIN=api.example.com`, `CORS_ORIGIN`/`APP_URL=https://app.example.com`, `COOKIE_SAMESITE=lax` → `cd /opt/quizarena && docker compose up -d` (Caddy gets the new certificate automatically; watch `docker compose logs caddy`) → §8.2 (Vercel domain) → update Vercel env `VITE_API_URL`/`VITE_SOCKET_URL` to `https://api.example.com` and **redeploy** → §6b domain verification in Resend → check login in Safari/iPhone. Hosts will have to log in again once (old cookies belonged to the old hostname).

### 5.1 Point `api.example.com` at the server

**What & why:** Caddy can only get a Let's Encrypt certificate for a real hostname that resolves to this server. We create one DNS **A record**.

**Do it** — at your registrar's DNS page:
- **Porkbun:** Account → **Domain Management** → your domain → **DNS** → Add record: **Type** `A`, **Host** `api`, **Answer** `<EIP>`, **TTL** `600` → **Add**.
- **Cloudflare:** your domain → **DNS → Records → Add record**: Type `A`, Name `api`, IPv4 `<EIP>`, **Proxy status: DNS only (grey cloud)**, TTL Auto → **Save**. Grey cloud matters: with the orange proxy on, Cloudflare sits in front and Caddy's certificate check and our WebSocket setup get more complicated.

Delete any default "parking" A/ALIAS records on `api` the registrar may have added.

**Check it worked** 🖥️ **My laptop (Fedora)**
```bash
dig +short api.example.com      # prints <EIP> (can take a few minutes)
```

### 5.2 Copy the infra files and create `.env`

**What & why:** the server needs four files from the repo's `infra/` folder, plus a `.env` with real values. Secrets are typed **on the server**, never committed and never copied from a file in the repo.

🖥️ **My laptop (Fedora)** (from the repo root)
```bash
scp infra/docker-compose.prod.yml quizarena:/opt/quizarena/docker-compose.yml
scp infra/Caddyfile infra/redis.conf infra/scripts/deploy.sh infra/scripts/rollback.sh quizarena:/opt/quizarena/
scp infra/.env.production.example quizarena:/opt/quizarena/.env
```

☁️ **EC2 server**
```bash
cd /opt/quizarena
chmod 600 .env
chmod +x deploy.sh rollback.sh
# generate secrets and paste them into .env in the next step
echo "REDIS_PASSWORD=$(openssl rand -hex 32)"
echo "JWT_ACCESS_SECRET=$(openssl rand -base64 48)"
echo "METRICS_TOKEN=$(openssl rand -hex 24)"
nano .env
```
Fill in (values in `<>` are yours; leave `MONGODB_URI` and `RESEND_API_KEY` for §6/§6b):
```dotenv
# --- compose / caddy ---
ECR_REGISTRY=<ACCOUNT_ID>.dkr.ecr.ap-south-1.amazonaws.com
IMAGE_TAG=<SHA from §2.5>
API_DOMAIN=api.example.com
ACME_EMAIL=<your email>
# --- server ---
NODE_ENV=production
PORT=3000
MONGODB_URI=
REDIS_URL=redis://redis:6379
REDIS_PASSWORD=<generated>
JWT_ACCESS_SECRET=<generated>
ACCESS_TOKEN_TTL=15m
REFRESH_TOKEN_TTL=7d
CORS_ORIGIN=https://app.example.com
COOKIE_SECURE=true
COOKIE_SAMESITE=lax             # 'none' only without your own domain (§5.0)
APP_URL=https://app.example.com
RESEND_API_KEY=
EMAIL_FROM=QuizArena <reports@example.com>
METRICS_TOKEN=<generated>
LOG_LEVEL=info
TRUST_PROXY=1
RATE_LIMIT_BYPASS_TOKEN=
```
Save with `Ctrl+O`, `Enter`, exit with `Ctrl+X`.

**Check it worked:** `ls -l /opt/quizarena/.env` → `-rw------- 1 ubuntu ubuntu`. `grep -c '=$' .env` counts only the intentionally empty lines (MONGODB_URI, RESEND_API_KEY, RATE_LIMIT_BYPASS_TOKEN → `3`).

### 5.3 What the Caddyfile does

The repo's `infra/Caddyfile` (authoritative copy is in the repo; this is what it means):

```caddyfile
{
	email {$ACME_EMAIL}
	# Uncomment for the very first certificate test, then comment out again:
	# acme_ca https://acme-staging-v02.api.letsencrypt.org/directory
}

{$API_DOMAIN} {
	encode zstd gzip
	reverse_proxy server-1:3000 server-2:3000 {
		lb_policy least_conn       # new connection → replica with fewer active connections
		lb_try_duration 5s         # if one replica is down, retry on the other for up to 5 s
		health_uri /health         # active health check …
		health_interval 5s         # … every 5 s; unhealthy replicas get no traffic
		health_timeout 2s
	}
	log {
		output stdout
		format json
	}
}
```

- A site block named after a real hostname makes Caddy **automatically** obtain and renew a Let's Encrypt certificate (HTTP-01 challenge on port 80) and redirect HTTP → HTTPS.
- `reverse_proxy` handles **WebSocket upgrades automatically** — no special config, unlike nginx.
- No sticky sessions: Socket.io runs WebSocket-only (PLAN.md D11), so each connection is one long TCP stream that stays on one replica by nature.

### 5.4 Get the certificate (staging first, then real)

**What & why:** Let's Encrypt limits how many certificates you can request per week. If something's misconfigured and Caddy retries, you can lock yourself out for days. So first get a **staging** (fake, untrusted) certificate to prove the setup works, then switch to the real one.

☁️ **EC2 server**
```bash
cd /opt/quizarena
sed -i 's|^\t# acme_ca |\tacme_ca |' Caddyfile      # turn ON staging
grep acme_ca Caddyfile                                # line now has no leading '#'
docker compose up -d caddy
docker compose logs -f caddy      # watch; Ctrl+C to stop watching
```
Look for `certificate obtained successfully` with the staging CA in the issuer.

**Check it worked** 🖥️ **My laptop (Fedora)**
```bash
curl -vkI https://api.example.com 2>&1 | grep -iE 'issuer|HTTP/'
# issuer: ... (STAGING) ...       ← staging cert works
# HTTP/2 502                       ← expected: the Node servers aren't running yet
```

Now switch to the real certificate:

☁️ **EC2 server**
```bash
cd /opt/quizarena
sed -i 's|^\tacme_ca |\t# acme_ca |' Caddyfile      # staging OFF
docker compose up -d --force-recreate caddy
docker compose logs caddy | grep -i 'certificate obtained'
```

**Check it worked** 🖥️ **My laptop (Fedora)**
```bash
curl -vI https://api.example.com 2>&1 | grep -iE 'issuer|expire|HTTP/'
# issuer: C=US; O=Let's Encrypt; CN=...   (no "STAGING", and no -k needed)
# expire date: ~90 days from today
```
Caddy renews automatically ~30 days before expiry. Certificates are stored in the `caddy-data` Docker volume, so restarting Caddy doesn't request new ones.

---

## 6. MongoDB Atlas

### 6.1 Free cluster

**Do it** (https://cloud.mongodb.com):
1. Create an organization and project if asked (`quizarena`).
2. **Create** a cluster → choose the **Free** tier.
3. **Provider:** AWS · **Region:** **Mumbai (ap-south-1)** if listed for the free tier (same city as EC2 → ~1–2 ms latency); otherwise the nearest region offered.
4. **Name:** `quizarena` → **Create deployment**.

Limits to remember ([Atlas free cluster limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/)): 512 MB storage, **100 operations/second**, 500 connections. Our design keeps live games out of Mongo, so we're far below this.

### 6.2 Database user

**Do it:** left menu **Security → Database Access** (or **Database & Network Access**) → **Add New Database User**:
- **Authentication method:** Password · **Username:** `quizarena-app` · **Autogenerate Secure Password** → copy it into your password manager (autogenerated passwords are letters/digits, so no URL-encoding problems).
- **Database user privileges:** **Specific Privileges** → **Add specific privilege** → `readWrite` on database `quizarena`. (Least privilege: the app can't touch other databases or admin commands.)
- **Add user**.

### 6.3 Network access: only the Elastic IP (+ your laptop while developing)

**Do it:** **Security → Network Access** → **Add IP Address**:
- **Access List Entry:** `<EIP>/32` · **Comment:** `quizarena-prod EC2` → **Confirm**.
- Optional for local tools like MongoDB Compass: **Add Current IP Address** with comment `laptop (temporary)` and an expiry ("This entry is temporary" → 1 week). Local development uses the local Mongo container, so you rarely need this.

Never add `0.0.0.0/0`.

### 6.4 Connection string

**Do it:** **Database → Clusters** → `quizarena` → **Connect** → **Drivers** → copy the `mongodb+srv://…` string. Insert the password and add the database name and app name:
```
mongodb+srv://quizarena-app:<PASSWORD>@quizarena.xxxxx.mongodb.net/quizarena?retryWrites=true&w=majority&appName=quizarena
```
☁️ **EC2 server** — `nano /opt/quizarena/.env` → set `MONGODB_URI=` to that string → save.

**Check it worked** ☁️ **EC2 server** (one-off container with the Mongo shell; removed afterwards):
```bash
cd /opt/quizarena
docker run --rm --env-file .env mongo:8 sh -c 'mongosh "$MONGODB_URI" --quiet --eval "db.runCommand({ping:1})"'
docker image rm mongo:8
```
Expected: `{ ok: 1 }`. A timeout means the IP isn't allowed (§12 (7)); `bad auth` means a wrong password.

---

## 6b. Resend (email)

**What & why:** sends the host's end-of-game report. Free plan: 3,000 emails/month, 100/day ([Resend pricing](https://resend.com/docs/knowledge-base/what-is-resend-pricing)). Sending to anyone other than yourself requires a **verified domain**.

**Do it**
1. https://resend.com → sign up → **Domains → Add Domain** → `example.com` (or a subdomain like `mail.example.com`) → region closest to India if offered.
2. Resend shows DNS records (an MX + TXT for SPF on a `send` subdomain, and a TXT for DKIM `resend._domainkey`). Add each one exactly at your registrar's DNS page.
3. Back in Resend → **Verify DNS records**.
4. **API Keys → Create API Key** → name `quizarena-prod`, permission **Sending access**, domain `example.com` → copy it.
5. ☁️ **EC2 server**: `nano /opt/quizarena/.env` → `RESEND_API_KEY=<key>`, `EMAIL_FROM=QuizArena <reports@example.com>`, then `cd /opt/quizarena && docker compose up -d server-1 server-2`. With a key but no `EMAIL_FROM` the server refuses to start.

**Before you own a domain:** skip steps 1–3, create the key without a domain, and set `EMAIL_FROM=QuizArena <onboarding@resend.dev>`. Resend then delivers only to the address of your own Resend account, so register your QuizArena host account with that same address. Reports to other hosts are refused, which counts as a failed `email` job and harms nothing.

**Without a key** (empty `RESEND_API_KEY`) everything else works. The results page says "Email reports are not set up on this server", and the log has one line per game: `email not sent: RESEND_API_KEY is empty`.

**Check it worked:** the domain shows **Verified** (can take up to an hour). After the next finished game, Resend's **Emails** page lists the report as **Delivered**, and the log has `report sent`. "Email me the report" on the results page sends it again.

---

## 7. First deploy

### 7.1 Start everything

☁️ **EC2 server**
```bash
cd /opt/quizarena
docker compose pull            # pulls the server image from ECR via the instance role
docker compose up -d
docker compose ps
```
**Check it worked:** all four services (`caddy`, `redis`, `server-1`, `server-2`) show `running`, and the three with health checks show `(healthy)` within ~30 s.

☁️ **EC2 server**
```bash
docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}'
sudo ss -tlnp | grep -vE '127.0.0.1|::1'      # only :22, :80, :443 public
```
Each server should be well under its 450 MiB limit (≈ 80–120 MiB idle).

### 7.2 Health over HTTPS

🖥️ **My laptop (Fedora)**
```bash
for i in 1 2 3 4 5 6; do curl -s https://api.example.com/health; echo; done
```
Expected (repeated, mixing both instances):
```json
{"status":"ok","instance":"server-1","version":"<SHA>"}
{"status":"ok","instance":"server-2","version":"<SHA>"}
```
And readiness (Redis + Mongo reachable):
```bash
curl -s https://api.example.com/ready | jq
# { "status": "ready", "redis": "ok", "mongo": "ok", "instance": "server-x" }
```

### 7.3 WebSocket round trip from the browser

**What & why:** proves that WSS works through Caddy before the frontend is involved. This talks raw Engine.IO (the protocol under Socket.io).

🌐 **Browser** — open any `https://` page (e.g. `https://api.example.com/health`), press `F12` → **Console**, paste:
```js
const ws = new WebSocket('wss://api.example.com/socket.io/?EIO=4&transport=websocket');
ws.onmessage = (e) => console.log('got:', e.data);
ws.onopen = () => console.log('open');
```
**Check it worked:** `open`, then `got: 0{"sid":"…","upgrades":[],"pingInterval":25000,…}` — the `0` is Engine.IO's "open" packet. Every ~25 s you'll see `got: 2` (ping); the browser doesn't answer it here, so the server closes the test connection after the timeout. That's fine.

The full Socket.io round trip with `time:sync` is checked from the real frontend in §8.

---

## 8. Vercel (frontend)

### 8.1 Import the repo

**Do it** (https://vercel.com, signed in with GitHub):
1. **Add New… → Project** → **Import** `<gh-user>/quizarena` (grant Vercel access to the repo if asked).
2. **Framework Preset:** Vite. **Root Directory:** `apps/web` (click **Edit**). Leave build/output defaults (Node.js is pinned to 24.x by `engines` in `apps/web/package.json`, which overrides Vercel's newer default) — `apps/web/vercel.json` in the repo sets the SPA rewrite so deep links like `/play/123456` don't 404.
3. **Environment Variables** (all environments). If Vercel asks for a type, choose **Config**, not **Secret**: they are public addresses and settings, and a secret cannot be read again later to check it:

| Name | Value |
|---|---|
| `VITE_API_URL` | `https://api.example.com` |
| `VITE_SOCKET_URL` | `https://api.example.com` |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` (makes Vercel use the exact pnpm version pinned in `package.json`) |

4. **Deploy**.

`VITE_*` values are baked into the JavaScript at build time and visible to anyone — **only public URLs go here, never secrets.** Changing them requires a redeploy.

**Check it worked:** the deployment finishes; the `*.vercel.app` URL loads the app shell.

### 8.2 Custom domain `app.example.com`

**What & why:** the frontend and API must share the registrable domain `example.com` so the auth cookies are first-party (PLAN.md D10).

**Do it**
1. Vercel → project → **Settings → Domains** → **Add** → `app.example.com` → **Add**.
2. Vercel shows a **CNAME** record to create (name `app`, value like `cname.vercel-dns.com` or a project-specific value — use exactly what it shows).
3. Registrar DNS → add that CNAME (Cloudflare: **DNS only**, grey cloud).

**Check it worked:** Vercel's domain list shows `app.example.com` **Valid Configuration** with a certificate; 🖥️ `dig +short app.example.com` shows Vercel's target.

### 8.3 Production site talks to the backend

**Check it worked:**
1. Open `https://app.example.com/status`. The connection check shows **Connected**, a round-trip time in ms, and which instance answered. Reload a few times — you should see both `server-1` and `server-2`.
2. `F12` → **Network** tab → filter **WS** → a `socket.io/?EIO=4&transport=websocket` connection with status **101 Switching Protocols**; its **Messages** tab shows the `time:sync` exchange.
3. **CORS check** 🖥️ **My laptop (Fedora)**:
```bash
curl -si -H 'Origin: https://app.example.com' https://api.example.com/health | grep -i access-control
# access-control-allow-origin: https://app.example.com
# access-control-allow-credentials: true
curl -si -H 'Origin: https://evil.example.net' https://api.example.com/health | grep -i access-control
# (no output — other origins get no CORS headers, so browsers block them)
```
4. From Phase 2 on: create an account on the site → `F12` → **Application → Cookies → https://api.example.com** (Firefox: **Storage → Cookies**) shows `access` and `refresh` with **HttpOnly ✓, Secure ✓** and **SameSite Lax** (**None** without your own domain, §5.0). Reload → still logged in. Then delete only the `access` cookie and reload → still logged in, because the site used `refresh` to get a new one. Check Chrome, Firefox and Safari/iPhone. Without your own domain, Safari blocks these cookies and the login page says so.

---

## 9. Updating and rolling back

### 9.1 Deploy a new version (rolling restart)

**What & why:** CI pushes an image tagged with the commit SHA. You choose when to deploy it. `deploy.sh` restarts **one replica at a time** and waits for it to be healthy before touching the other, so the API never fully goes down; connected sockets on the restarting replica reconnect to the other one and players rejoin automatically.

**Before the first Phase 2 deploy** the server needs a valid `JWT_ACCESS_SECRET` (it was unused in Phase 1). ☁️ **EC2 server**:
```bash
cd /opt/quizarena
grep -cE '^JWT_ACCESS_SECRET=.{32,}' .env     # must print 1
grep -E '^COOKIE_(SECURE|SAMESITE)=' .env     # COOKIE_SECURE=true and COOKIE_SAMESITE=lax (none without your own domain)
```
If the first command prints `0`: `openssl rand -base64 48`, then `nano .env` and set `JWT_ACCESS_SECRET=<that value>`. With a missing or short secret the server refuses to start, and `deploy.sh` puts the old version back. Changing the secret later only means every host's page refreshes its session once.

**Frontend and API go live at different times.** Vercel publishes the site within a minute or two of the merge, but the API only changes when you run `deploy.sh`. When a release needs new endpoints (Phase 2 does), the pages that use them show errors such as `Route not found` in between, so deploy as soon as **release** is green. The same applies when you roll the server back: in Vercel → **Deployments**, promote the matching older deployment too.

1. Merge to `main` → wait for **Actions → release** to go green → copy the SHA (ECR → `quizarena-server` → Images shows it too).

2. ☁️ **EC2 server**
```bash
cd /opt/quizarena
./deploy.sh <SHA>
```
What it does (see `infra/scripts/deploy.sh`): saves the current `IMAGE_TAG`, writes the new one into `.env`, `docker compose pull --policy missing server-1 server-2` (tags are immutable, so an image already on the box is not pulled again), then for `server-1` then `server-2`: `docker compose up -d --no-deps <svc>` → waits up to 60 s for `healthy` → if a replica never becomes healthy it **puts the old tag back and exits non-zero**. On success it appends `<date> <old> -> <new>` to `deploy-history.log`.

**Check it worked** 🖥️ **My laptop (Fedora)**
```bash
for i in 1 2 3 4; do curl -s https://api.example.com/health | jq -r '.instance + " " + .version'; done
# both instances report the new <SHA>
```

**Deploying during a game** works, but avoid it: everyone sees "Reconnecting…" for a second or two, twice. No answer or score is lost, because the game lives in Redis and the question timer runs on whichever replica is up. If a phone is asleep, its replica takes about 3 s longer to stop.

**Check a live game after the deploy** (Phase 3 and later): host a published quiz, open the projector, join with two phones, and play two questions. The game id is in the address of the control page (`/host/<gameId>`). ☁️ **EC2 server**:
```bash
cd /opt/quizarena
docker compose logs --since 30m server-1 server-2 | grep '<gameId>' | grep 'game step'
# one line per step: "phase":"QUESTION", then "REVEAL", … and at last "ENDED", each with "players" and "answered".
# The steps may come from either replica.
```
To see that phones are spread over both replicas, set `LOG_LEVEL=debug` in `.env`, run `docker compose up -d`, play, then:
```bash
cd /opt/quizarena
docker compose logs --since 30m server-1 server-2 | grep '"event":"player:join"' | grep -o '"instance":"[^"]*"' | sort | uniq -c
```
Set it back to `info` afterwards: debug logs every event of every phone.

**Check the results after that game** (Phase 4 and later): on the control page, click **See results**. The page may say "Saving results…" for a moment. Compare the podium with the table, click **Download CSV**, and find the game under **Past games** on the dashboard. ☁️ **EC2 server**:
```bash
cd /opt/quizarena
docker compose logs --since 30m server-1 server-2 | grep '<gameId>' | grep -E 'game saved|report sent'
# "game saved" once, with the number of players; "report sent" only with a RESEND_API_KEY
```
A game that ended while MongoDB or a replica was down is saved on its own soon after both are back: usually within 30 seconds, at most about 2 minutes. The join code stops working an hour after the end. Games played before the Phase 4 deploy were never saved. One that ended less than 6 hours ago can still be: open `/games/<gameId>` as its host.

**If infra files changed** (compose, Caddyfile, redis.conf — the PR description will say so):
🖥️ `scp infra/docker-compose.prod.yml quizarena:/opt/quizarena/docker-compose.yml` (and/or the other files), then
☁️ `cd /opt/quizarena && docker compose up -d` (recreates only what changed). Caddyfile only: `docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile`.
**If env vars changed:** ☁️ `cd /opt/quizarena`, edit `.env` with `nano .env`, then `docker compose up -d` (Compose recreates the containers whose environment changed).

### 9.2 Roll back

☁️ **EC2 server**
```bash
cd /opt/quizarena
tail -5 deploy-history.log     # see what was deployed when
./rollback.sh                  # redeploys the previous tag from deploy-history.log (rolling, same checks)
# or explicitly:  ./deploy.sh <older-SHA>
```
ECR keeps the last 5 images, so you can go back up to 4 versions. **Check it worked:** `/health` shows the older SHA.

---

## 10. Operations

### 10.1 Logs

☁️ **EC2 server**
```bash
cd /opt/quizarena
docker compose logs -f --tail=100 server-1 server-2     # both replicas, live
docker compose logs --since 30m caddy                    # proxy log (JSON)
docker compose logs server-1 | grep '"level":50'         # errors only (pino level 50 = error)
```
Pretty logs on your laptop 🖥️ **My laptop (Fedora)**:
```bash
ssh quizarena 'cd /opt/quizarena && docker compose logs -f --no-log-prefix server-1' | pnpm dlx pino-pretty
```

### 10.2 Restart things

☁️ **EC2 server**
```bash
cd /opt/quizarena
docker compose restart server-1          # one replica (its sockets reconnect, to either replica: it is back within a second)
docker compose stop server-1             # to see failover: sockets move to server-2 …
docker compose start server-1            # … then bring it back
docker compose restart                   # everything (brief downtime)
docker compose down && docker compose up -d   # full recreate (volumes kept)
sudo reboot                              # whole machine; containers come back (restart: unless-stopped)
```

### 10.3 Metrics

🖥️ **My laptop (Fedora)**
```bash
curl -s -H "Authorization: Bearer <METRICS_TOKEN>" https://api.example.com/metrics | jq
```
Caddy picks a replica for each request; `instance` says which one answered. To ask a particular one, ☁️ **EC2 server**:
```bash
cd /opt/quizarena
docker compose exec server-1 node -e 'fetch("http://127.0.0.1:3000/metrics", { headers: { authorization: `Bearer ${process.env.METRICS_TOKEN}` } }).then((r) => r.text()).then(console.log)'
```

| Field | Meaning | Healthy |
|---|---|---|
| `sockets` | phones (`play`) and host pages (`host`) connected to **this replica** | about half of all on each |
| `eventLoopLagP99Ms` | how late this replica reacted in the slowest 1% of moments, since the last request to it | < 50 |
| `heapUsedMb`, `rssMb` | memory of this replica: JavaScript only, and all of it | heap well under 320, not rising day by day |
| `answers` | answers this replica handled since it started. `duplicate`: sent twice, counted once. `rejected`: by reason, e.g. `WINDOW_CLOSED` = too late | |
| `games` | **all replicas**: `running`, and `unsaved` = over, but not in MongoDB yet | `unsaved: 0` a minute after a game |
| `queues` | **all replicas**: jobs per queue. `failed` keeps a job for 7 days | `failed: 0` |

`games` and `queues` are `null` when Redis does not answer within 2 seconds.

### 10.4 Redis backup (manual, on demand)

**What & why:** Redis holds only live games (finished games are in Atlas) and BullMQ queues. Scheduled backups were cut (PLAN.md scope). Before risky maintenance, take a copy:

☁️ **EC2 server**
```bash
cd /opt/quizarena
docker compose exec -e REDISCLI_AUTH="$(grep ^REDIS_PASSWORD= .env | cut -d= -f2)" redis redis-cli BGREWRITEAOF
docker run --rm -v quizarena_redis-data:/data:ro -v "$PWD":/backup alpine \
  tar czf /backup/redis-$(date +%F).tgz -C /data .
```
🖥️ **My laptop (Fedora)** `scp quizarena:/opt/quizarena/redis-*.tgz ~/backups/`

### 10.5 CloudWatch alarms (CPU and status check)

**What & why:** EC2 sends basic metrics (CPU, network, status checks) to CloudWatch every 5 minutes for free; up to 10 alarms are free. Two alarms email you when something's wrong.

**Do it** — CPU alarm:
1. **CloudWatch** → **Alarms → All alarms → Create alarm → Select metric** → **EC2 → Per-Instance Metrics** → tick `CPUUtilization` for your instance ID → **Select metric**.
2. **Statistic:** Average · **Period:** 5 minutes · **Threshold:** Static, **Greater than** `80` · **Additional configuration → Datapoints to alarm:** `2 out of 2` (10 minutes of high CPU) → **Next**.
3. **Notification:** In alarm → **Create new topic** → name `quizarena-alerts` → email → **Create topic** → **Next**.
4. **Alarm name:** `quizarena-cpu-high` → **Next → Create alarm**.
5. Open your email → **Confirm subscription** from AWS Notifications (the alarm can't email you until you do).

Status check alarm with auto-recovery:
1. **EC2 → Instances** → select `quizarena-prod` → **Actions → Monitor and troubleshoot → Manage CloudWatch alarms**.
2. **Create an alarm** · **Alarm notification:** `quizarena-alerts` · **Alarm action:** **Recover** · **Alarm thresholds:** metric **Status check failed: system**, Max, consecutive periods `2`, period 1 minute (or 5) → **Create**.

"Recover" moves the instance to healthy hardware if AWS's host fails, keeping the same IP, volume and instance ID.

Optional third alarm (useful before load tests): `CPUCreditBalance` **Lower than** `30` → email. In standard mode the instance is throttled to its baseline (20% per vCPU) when credits run out.

**Check it worked:** both alarms show **OK** (or "Insufficient data" for the first few minutes); the SNS subscription shows **Confirmed**.

### 10.6 Weekly check (10 minutes, every Sunday)

| Check | Where | Healthy |
|---|---|---|
| Real costs | Billing → Cost Explorer, **exclude Credit** | ≈ $1/week or less |
| Credits left, plan end date | Billing → Credits / Free Tier | plan end ≈ 2027-06-19; credits ≫ remaining spend |
| Site up | `curl -s https://api.example.com/ready` | `ready` |
| Disk | ☁️ `df -h /` | < 70% used |
| Docker disk | ☁️ `docker system df` → if images > 3 GB: `docker image prune -a --filter "until=168h"` | |
| Memory | ☁️ `free -h`, `docker stats --no-stream` | swap used near 0 |
| Pending reboot | ☁️ `ls /var/run/reboot-required` | if present and no game running: `sudo reboot` |
| Docker updates | ☁️ `sudo apt-get update && apt list --upgradable` | upgrade when no game is running |
| Certificate | 🖥️ `curl -vI https://api.example.com 2>&1 \| grep 'expire date'` | > 30 days away |
| Failed jobs | `/metrics` | `failed: 0` in every queue |
| Unsaved games | `/metrics` | `unsaved: 0` (if not: §12 (11)) |

---

## 11. Load test day

**Goal:** honestly measure how one 500-player game behaves on this exact setup (PLAN.md D17). What the numbers mean and how the scripts work: `loadtest/README.md`.

### 11.1 Before you start

- Run it **locally first** and fix problems there. 🖥️ **My laptop (Fedora)**, from the repo root:

```bash
cd loadtest
./local.sh up             # this stack on your laptop: two replicas behind Caddy
pnpm run game:500
pnpm run verify -- --game <gameId>
./local.sh down
```
- Only then run against production, once. Pick a time when nobody is using the site.
- **Where it runs:** from your laptop (one machine = one clock, which makes broadcast skew measurable). Don't run the load generator on the EC2 instance — it would compete with the server for the same 2 vCPUs and the numbers would be meaningless. Use a cable or stand close to the router, and close video calls and downloads.
- **The version you measure must be the one that is live:** `curl -s https://api.example.com/health` shows the SHA of `main`. The bypass token only exists from Phase 5 on, so deploy that first (§9.1).
- **Duration:** a game of 10 questions with 500 players takes about 3½ minutes, the 100-player one a little less.
- **Cost:** data transfer for 500 players × 10 questions ≈ tens of MB; inbound traffic is free and outbound is inside the 100 GB/month free allowance → **$0**. CPU in standard mode can't produce surplus-credit charges.
- **CPU credits:** CloudWatch → EC2 → `CPUCreditBalance` for the instance should be well above 50 before starting. If it's low, the instance gets throttled mid-test and you'd be measuring the throttle. Record the balance before and after.
- **Rate-limit bypass:** all 500 virtual players come from your one home IP and would hit the limit of 60 joins a minute. Temporarily set a bypass token. It lifts only that limit, and the replicas log a warning at every start for as long as it is set:

☁️ **EC2 server**
```bash
cd /opt/quizarena
sed -i "s|^RATE_LIMIT_BYPASS_TOKEN=.*|RATE_LIMIT_BYPASS_TOKEN=$(openssl rand -hex 16)|" .env
grep RATE_LIMIT_BYPASS_TOKEN .env      # copy the value for the laptop
docker compose up -d server-1 server-2
```

### 11.2 Run

🖥️ **My laptop (Fedora)** — from the repo root. The host account must exist: create one for this on the site, because the test game appears under its **Past games**.
```bash
cd loadtest
ulimit -n 8192                                   # every virtual player is a socket
export TARGET=https://api.example.com            # the API
export ORIGIN=https://app.example.com            # the site: the API accepts writes only from there
export HOST_EMAIL=<host account>
printf 'Password: '; read -rs HOST_PASSWORD; export HOST_PASSWORD; echo
printf 'Bypass token: '; read -rs BYPASS_TOKEN; export BYPASS_TOKEN; echo
```
Paste the two `printf` lines one at a time: each waits for your input and shows nothing while you type or paste.

In a **second terminal**, 🖥️ **My laptop (Fedora)**, in `loadtest/`, start measuring CPU and memory of the containers:
```bash
pnpm run stats -- --ssh quizarena                # Ctrl+C after the game shows and saves the peaks
```
Then, in the first terminal:
```bash
pnpm run game:500                                # 1 scripted host + 500 players, 10 questions
```

When the game is over, check it against what the server stored (within an hour, then Redis forgets the game):
```bash
pnpm run verify -- --game <gameId> --ssh quizarena      # last line starts with PASSED
```

The run prints answer-ack p50/p95/p99, reveal fan-out p95, broadcast skew, refused answers and disconnects, and writes `loadtest/results/<date>T<time>-prod-500.{summary,recording,artillery}.json`. `No problems.` at the end is a clean run. Lines starting with `PROBLEM` mean that the numbers must not be used. A `NOTE` says how many answers are missing from the numbers because connections dropped: mention it next to them, or run again when your connection is better. `Ctrl+C` ends the game on the server too.

### 11.3 Replica-restart test

Same terminal and variables, and `pnpm run stats` again in the second one if you want the peaks:
```bash
pnpm run game:100
```
When it prints "question 3 shown", count to five, so that the restart hits the answers and not the "Get ready". Then, in another terminal 🖥️ **My laptop (Fedora)**:
```bash
ssh quizarena 'cd /opt/quizarena && docker compose restart server-1'
```
Then `pnpm run verify -- --game <gameId> --ssh quizarena` checks: the game finished, every player's final score equals the sum of their stored answers on the phone, in Redis and in MongoDB, no accepted answer is missing, and none was stored after its question ended. The summary must show disconnects above 0; otherwise nobody was connected to `server-1` and the test proved nothing.

### 11.4 Clean up and record honestly

☁️ **EC2 server**
```bash
cd /opt/quizarena
sed -i 's|^RATE_LIMIT_BYPASS_TOKEN=.*|RATE_LIMIT_BYPASS_TOKEN=|' .env
docker compose up -d server-1 server-2
docker compose exec -T server-1 printenv RATE_LIMIT_BYPASS_TOKEN     # must print an empty line
docker compose exec -T server-2 printenv RATE_LIMIT_BYPASS_TOKEN     # must print an empty line
```
🖥️ **My laptop (Fedora)**, in `loadtest/`: keep the raw files, and forget the password:
```bash
ls results/*prod*                                # every file starts with its date and time (UTC)
cp results/<date>T<time>-prod-500.{summary,artillery}.json ../docs/load-test/
cp results/<date>T<time>-prod-100.{summary,artillery}.json ../docs/load-test/
cp results/<date>T<time>-prod.stats.txt ../docs/load-test/
unset HOST_PASSWORD BYPASS_TOKEN
```
Then fill in the production columns of "Measured results" in `README.md`, both tables: the values from the summary, the date, your connection (city, Wi-Fi or cable), peak CPU and memory from `stats`, CPU credit balance before and after. The setup is already there: **t4g.small (2 vCPU Graviton2, 2 GB), 2 replicas, Redis on the same box**. If 500 didn't hold, try `pnpm run game --players 300`, write the highest level that did and what saturated (CPU? event loop? memory?). **Never round up or estimate a number you didn't measure.**

---

## 12. Troubleshooting top 10

Run `cd /opt/quizarena` first: the ☁️ commands here that use `docker compose` or `.env` only work in that folder. Anywhere else they answer `no configuration file provided: not found`.

**(1) SSH: `Connection timed out`**
- Cause: almost always your home IP changed and the security group only allows the old one. Check 🖥️ `curl -s https://checkip.amazonaws.com` vs the SSH rule's source.
- Fix: **EC2 → Security Groups → `quizarena-sg` → Edit inbound rules** → SSH rule → Source **My IP** → Save.
- Other causes: instance stopped; wrong `HostName` in `~/.ssh/config`; using port 22 from a network that blocks it (some college Wi-Fi) → try a phone hotspot.
- Emergency console access: **EC2 → Instances → Connect → EC2 Instance Connect** (needs the SG to allow 22 from AWS's Instance Connect range for ap-south-1; add temporarily, remove after).

**(2) SSH: `Permission denied (publickey)` or `UNPROTECTED PRIVATE KEY FILE`**
- `UNPROTECTED`: 🖥️ `chmod 400 ~/.ssh/quizarena-key.pem`.
- `Permission denied`: wrong user (it's `ubuntu`, not `ec2-user`), or wrong key. Debug: 🖥️ `ssh -v quizarena 2>&1 | grep -E 'Offering|Authentications'` — the offered key must be `quizarena-key.pem`. `IdentitiesOnly yes` stops ssh from trying other keys first and getting cut off after too many attempts.

**(3) ECR pull fails: `no basic auth credentials` / `AccessDeniedException` / `not authorized to perform ecr:...`**
- ☁️ `cat ~/.docker/config.json` — the registry hostname must match exactly (account ID, `ap-south-1`).
- ☁️ `which docker-credential-ecr-login` must print a path.
- Instance role attached? **EC2 → instance → Details → IAM Role** = `quizarena-ec2-ecr-pull`; if empty: **Actions → Security → Modify IAM role**.
- Role has `AmazonEC2ContainerRegistryPullOnly`?
- Metadata reachable? ☁️ `TOKEN=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 60'); curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/iam/security-credentials/` → prints the role name.
- Image tag typo: ECR → Images, compare the SHA.

**(4) `exec format error` / `no matching manifest for linux/arm64`**
- Cause: an amd64 image on the arm64 server. ☁️ `docker image inspect --format '{{.Architecture}}' <image>` must be `arm64`.
- Fix: the release workflow must run on `ubuntu-24.04-arm` (or use `platforms: linux/arm64`). Images built on your x86 laptop are amd64 — never push those to ECR.

**(5) Caddy can't get a certificate**
- ☁️ `docker compose logs caddy | grep -iE 'error|challenge'`.
- DNS not pointing here yet: 🖥️ `dig +short api.example.com` must equal `<EIP>`; wait for propagation.
- Port 80 closed: the SG must allow 80 from anywhere (Let's Encrypt validates from many IPs).
- Cloudflare orange cloud: switch the `api` record to **DNS only**.
- `too many certificates` / rate limited: you hit Let's Encrypt limits — switch to staging (§5.4), fix the cause, wait for the limit window. This is why staging comes first.
- `API_DOMAIN` empty: ☁️ `docker compose config | grep -A2 caddy` shows the substituted values.

**(6) CORS or cookie errors in the browser**
- Console: `blocked by CORS policy: No 'Access-Control-Allow-Origin'` → server `CORS_ORIGIN` must be **exactly** `https://app.example.com` (scheme, no trailing slash). Fix `.env` → `docker compose up -d server-1 server-2`.
- The same setting guards WebSockets: a page whose origin isn't in `CORS_ORIGIN` (or the API's own hostname) is refused during the handshake, and the `/status` page stays on **Reconnecting…**.
- `…credentials mode is 'include'… must not be '*'` → origin must be explicit (it is, from env) and `credentials: true`.
- Login page says **Your browser blocked the sign-in cookie**: the password was right, but the browser did not keep the cookies. On your own domain this should not happen: check that site and API share it, `COOKIE_SECURE=true` and `COOKIE_SAMESITE=lax`. Without your own domain (§5.0) it is expected in Safari/iPhone, in Chrome Incognito and wherever third-party cookies are blocked; use Chrome or Firefox in a normal window. If it happens there too, `COOKIE_SAMESITE` must be `none`.
- Every login or save answers 403 `Request from an unknown origin`: the page's address isn't in `CORS_ORIGIN`. Vercel **preview** URLs always end up here, by design (PLAN.md D10). Use the production URL.
- Diagnose with 🖥️ the `curl -si -H 'Origin: …'` commands in §8.3.

**(7) Atlas: server can't connect (`MongoServerSelectionError`, timeout)**
- IP not on the access list: **Atlas → Network Access** must contain `<EIP>/32` exactly. If you ever release and re-allocate the Elastic IP, update it.
- Wrong password / URL-encoding: special characters in passwords must be percent-encoded; regenerate an alphanumeric one.
- Test with the one-off `mongosh` command in §6.4.
- Cluster paused after long inactivity: Atlas UI shows **Resume**.

**(8) WebSocket fails (`WebSocket connection to 'wss://…' failed`, or reconnect loops)**
- 🖥️ test raw WSS with the §7.3 snippet. If raw works but the app doesn't: the client must use `transports: ['websocket']` and `VITE_SOCKET_URL=https://api.example.com` (no path). Redeploy on Vercel after changing env vars.
- `400 Bad Request` with `"Session ID unknown"` → something is using polling without stickiness; check both client and server config say WebSocket-only.
- `PROTOCOL_MISMATCH` → frontend and backend versions differ; deploy both.
- Only some networks fail → that network blocks WebSockets; known limitation (PLAN.md D11).
- 502 from Caddy → both replicas unhealthy: ☁️ `docker compose ps`, `docker compose logs server-1`.

**(9) Out of memory (containers restarting, `OOMKilled`)**
- ☁️ `docker inspect --format '{{.Name}} {{.State.OOMKilled}} {{.RestartCount}}' $(docker compose ps -q)`.
- ☁️ `free -h` (swap active?), `docker stats`, `sudo dmesg -T | grep -i -E 'oom|killed process'`.
- Fix: check for a memory leak in `/metrics` heap over time; lower `--max-old-space-size`; confirm swap is on (§4.4). Redis at its `maxmemory` with `noeviction` returns errors instead of being killed — check ☁️ `docker compose exec -e REDISCLI_AUTH=… redis redis-cli INFO memory`.

**(10) Disk full / wrong or missing env vars**
- Disk: ☁️ `df -h /`, `docker system df`, `sudo du -sh /var/lib/docker/* | sort -h | tail`. Fix: `docker image prune -a --filter "until=168h"`, `sudo journalctl --vacuum-size=200M`. Log rotation (§4.3) prevents the usual cause.
- Env: the server **validates its env with zod at startup** and exits with a message naming the bad variable → ☁️ `docker compose logs server-1 | head -30`. See what a container actually received: `docker compose exec server-1 printenv | sort` (careful: prints secrets to your terminal). `docker compose config` shows substituted compose values. Remember `.env` changes need `docker compose up -d` (not just `restart`) to take effect.

**(11) Results stay on "Saving results…", or `/metrics` shows `unsaved` above 0**
- Nothing is lost yet: an unsaved game stays in Redis for 7 days, and the replicas keep trying, with pauses of up to about 2 minutes. **Do not delete the `redis-data` volume.**
- ☁️ `docker compose logs --since 10m server-1 server-2 | grep 'saving a game failed' | tail -3` → `err` says why. Usually MongoDB is unreachable: check `/ready` and (7).
- Once the cause is gone, the game is saved within about 2 minutes and the page updates itself. No restart is needed.
- `failed` above 0 only in `email`: `docker compose logs server-1 server-2 | grep 'sending a report failed'`. `403` = the domain is not verified, or `onboarding@resend.dev` with someone else's address (§6b); `429` = the daily limit of 100. The results themselves are saved. Send the report again from the results page.

---

## 13. Teardown checklist (end of the 6 months)

Do this **before ~2027-06-19** (or decide to upgrade to the Paid plan instead).

**Export first**
- [ ] 🖥️ Atlas data: Atlas UI → cluster → **Collections** → export, or 🖥️ `mongodump --uri "<MONGODB_URI>" --out ~/backups/quizarena-$(date +%F)` (install `mongodb-database-tools` or run it in the `mongo:8` container; temporarily add your laptop IP in Atlas Network Access).
- [ ] Download a few CSV exports and the final load-test JSON for your portfolio.
- [ ] Make sure the README has the demo GIF and measured results — the live link will stop working.

**Delete (in this order)**
- [ ] **EC2 → Instances** → `quizarena-prod` → **Actions → Instance settings → Change termination protection** → off → **Instance state → Terminate**.
- [ ] **EC2 → Elastic Block Store → Volumes**: none left (the root volume is deleted on terminate by default; delete any `available` volume).
- [ ] **EC2 → Elastic Block Store → Snapshots**: delete any (we never created one, check anyway).
- [ ] **EC2 → Network & Security → Elastic IPs** → select → **Actions → Release Elastic IP addresses** (keeps billing while allocated, even with no instance).
- [ ] **EC2 → Key Pairs** → delete `quizarena-key`; **Security Groups** → delete `quizarena-sg`.
- [ ] **ECR → Repositories** → `quizarena-server` → **Delete** (deletes all images).
- [ ] **CloudWatch → Alarms** → delete both; **SNS → Topics** → delete `quizarena-alerts`.
- [ ] **IAM → Roles** → delete `github-actions-ecr-push` and `quizarena-ec2-ecr-pull`; then delete the GitHub provider in CloudShell: `aws iam delete-open-id-connect-provider --open-id-connect-provider-arn arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com`.
- [ ] GitHub repo → **Settings → Variables** → delete the AWS variables (the workflow will then skip/fail the push job; disable `release.yml`).
- [ ] **Budgets**: keep them until the account closes (free, and they'd catch anything you missed), or delete.
- [ ] Atlas: terminate the cluster (or keep it — it's free); delete the network access entry for the old Elastic IP.
- [ ] Registrar DNS: delete the `api` A record (it would point at an IP AWS gives to someone else).
- [ ] Vercel: keep the frontend with a "demo offline" banner, or delete the project.
- [ ] Final check after 2–3 days: **Billing → Bills** for the current month shows no new usage line items; **Cost Explorer** (credits excluded) flat at $0.

---

## 14. Things I should be able to explain in an interview

1. **Why one EC2 instance with Docker Compose instead of ECS/EKS + ALB + ElastiCache?** Cost: an ALB alone is ~$16+/month plus its public IPs; ElastiCache and NAT gateways would blow a $25 budget. For 10–20 real users, one Graviton box is plenty. I still proved horizontal scaling at the app tier: 2 replicas behind Caddy with the Socket.io Redis adapter. Trade-off: the box is a single point of failure — I know what I'd change for HA (ALB + 2 instances in 2 AZs + managed Redis).
2. **Why Graviton (arm64)?** Cheaper per vCPU, covered by the T4g free trial. Consequence: images must be built for arm64 — done natively on GitHub's arm runners, which also avoids slow QEMU emulation.
3. **What is the Socket.io Redis adapter doing?** Each replica only knows its own sockets. When server-1 emits to room `game:42`, the adapter publishes it on Redis pub/sub; server-2 receives it and delivers it to its own sockets in that room.
4. **Why WebSocket-only, no sticky sessions?** Long-polling needs every request of a session on the same replica; WebSocket is one long connection that stays on one replica naturally. Trade-off: no fallback for networks that block WebSockets.
5. **How does GitHub push to ECR without keys?** OIDC: GitHub signs a short-lived token saying which repo/branch is running; IAM trusts GitHub's identity provider and a role whose trust policy only allows `repo:<me>@<owner-id>/quizArena@<repo-id>:ref:refs/heads/main`; STS returns temporary credentials. Nothing secret is stored in GitHub.
6. **How does the server pull from ECR without keys?** An instance role; the credential helper gets temporary credentials from the instance metadata service (IMDSv2, token-protected against SSRF).
7. **Why an Elastic IP, and what does it cost?** Stable address for DNS across stop/start; since 2024 every public IPv4 costs $0.005/hour, attached or not.
8. **How does HTTPS work here?** Caddy answers Let's Encrypt's HTTP-01 challenge on port 80, stores the cert in a volume, renews ~30 days before the 90-day expiry. I tested with the staging CA first to avoid rate limits.
9. **Security layers:** SG allows only 22 (my IP), 80, 443; Redis/Node aren't published; IMDSv2; no keys on the box or in GitHub; secrets only in a `chmod 600` `.env`; Atlas allows only the Elastic IP with a least-privilege user; unattended security updates; why ufw + Docker is a trap.
10. **Why are cookies same-site, and why did I need a domain?** `vercel.app` is on the Public Suffix List, so `x.vercel.app` → `api.other.com` is cross-site and Safari blocks those cookies. Putting both on `example.com` makes them first-party; `SameSite=Lax` then works everywhere.
11. **How do deploys and rollbacks work?** Immutable SHA tags; a script restarts one replica at a time behind Caddy's health checks; failed health → automatic revert; rollback = deploy the previous SHA from the history file.
12. **How do you stay inside the budget?** Budgets with credits excluded (credits otherwise hide spending), $1 tripwire, Free Tier alerts, standard CPU credit mode (unlimited mode bills surplus credits even in the free trial), ECR lifecycle policy, log rotation, teardown checklist. Free plan specifics: not billed, but it ends at 6 months or when credits run out, and upgrading is one-way.
13. **What happens if a replica dies mid-game?** State is in Redis, timers are BullMQ jobs, Caddy's health check stops routing to it, clients reconnect to the other replica and rejoin with their token. I tested it under load and report the result.
14. **How did you measure performance honestly?** Load generator on a separate machine, defined metrics, instance size and client location stated, CPU credit balance checked so throttling doesn't distort results, raw report published.
15. **What would you do with more budget?** ALB + Auto Scaling group across 2 AZs, ElastiCache for Redis, CloudWatch agent for memory metrics and log shipping, a deploy pipeline with approvals (CodeDeploy or GitHub environments), S3 + CloudFront for images.
