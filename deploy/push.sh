#!/usr/bin/env bash
# Push this folder to a brand-new GitHub repository.
# Run it from inside the themar folder on your own computer:
#
#   bash deploy/push.sh https://github.com/<user>/<repo>.git
#
# Create the repository on GitHub first, empty — no README, no .gitignore,
# no licence. This script does the rest.

set -euo pipefail
REPO="${1:-}"

if [[ -z "$REPO" ]]; then
  echo "usage: bash deploy/push.sh <git-repo-url>"
  echo "   eg: bash deploy/push.sh https://github.com/aabakr1983/Themar.git"
  exit 1
fi
if [[ ! -f package.json || ! -d src ]]; then
  echo "run this from inside the themar folder (the one holding src/ and public/)"
  exit 1
fi

git init -q 2>/dev/null || true
git add -A
git -c user.email="${GIT_EMAIL:-admin@themar.local}" \
    -c user.name="${GIT_NAME:-Themar}" \
    commit -q -m "Themar Academy pickup and attendance system" || echo "nothing new to commit"
git branch -M main
git remote remove origin 2>/dev/null || true
git remote add origin "$REPO"
git push -u origin main --force

echo
echo "✓ pushed to $REPO"
echo
echo "Now, on a fresh Ubuntu server:"
echo "  curl -fsSL https://raw.githubusercontent.com/\${OWNER}/\${REPO}/main/deploy/setup.sh -o setup.sh"
echo "  sudo bash setup.sh <your-domain> $REPO"
