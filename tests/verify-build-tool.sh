#!/bin/sh
# Isolated command peers for verify-build.test.mjs. All output is relative to its temporary checkout.
set -e
tool=${0##*/}
if [ "$tool" = rustc ]; then
  echo fixture-rustc
  exit 0
fi
[ -d target ] || mkdir -p target
printf '%s %s\n' "$tool" "$*" >> target/calls.txt
case "$tool:$1" in
  cargo:build)
    profile=debug
    for arg do
      if [ "$arg" = --release ]; then profile=release; fi
    done
    mkdir -p "target/$profile"
    printf '%s\n' '#!/bin/sh' 'printf "palboo 1.0.0"' > "target/$profile/palboo"
    chmod 755 "target/$profile/palboo"
    ;;
  npm:run)
    case "$2" in
      format:check) [ -z "$FAIL_FORMAT" ] || exit 37 ;;
      typecheck) [ -z "$FAIL_TYPES" ] || exit 31 ;;
      build:web|build:web:assets)
        if [ -n "$WAIT_FOR_WEB" ]; then
          : > target/writing
          deadline=$(( $(date +%s) + 10 ))
          while [ -e target/pause ]; do
            [ "$(date +%s)" -lt "$deadline" ] || exit 43
            sleep 0.01
          done
        fi
        mkdir -p target/web
        if [ -n "$BUILD_FAIL" ]; then
          printf partial > target/web/index.html
          exit 1
        fi
        printf '\377' > target/web/font.woff2
        for entry in index board feature reader; do
          [ "$entry" != "$OMIT_ENTRY" ] || continue
          if [ -n "$VITE_FIXTURE_VARIANT" ]; then
            printf '%s/%s' "${NODE_ENV-undefined}" "$VITE_FIXTURE_VARIANT" > "target/web/$entry.html"
          else
            cat ui/entry.js > "target/web/$entry.html"
          fi
        done
        ;;
    esac
    ;;
esac
