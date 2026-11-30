#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/.."

root="$PWD"
word_include="$root/../native-word-probe/include"
ppt_include="$root/include"
build_dir="$root/build"
bundle="$build_dir/EquationLabPptBridge.bundle"
program="$bundle/Contents/MacOS/EquationLabPptBridge"
registry="$bundle/Contents/Resources/EquationLab.reg"
standalone_reg="$build_dir/EquationLab.reg"

mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
cp "$root/Info.plist" "$bundle/Contents/Info.plist"

xcrun clang++ -arch arm64 -std=c++20 -Wall -Wextra -Werror -O2 -fvisibility=hidden -c \
  -I "$word_include" -I "$ppt_include" \
  "$root/src/ppt_equation_object.cpp" -o "$build_dir/ppt_equation_object.o"

xcrun clang++ -arch arm64 -std=c++20 -ObjC++ -fobjc-arc -Wall -Wextra -Werror -O2 -fvisibility=hidden -c \
  -I "$word_include" -I "$ppt_include" \
  "$root/src/ppt_transport.mm" -o "$build_dir/ppt_transport.o"

xcrun clang++ -arch arm64 -std=c++20 -ObjC++ -fobjc-arc -Wall -Wextra -Werror -O2 -fvisibility=hidden -c \
  -I "$word_include" -I "$ppt_include" \
  "$root/src/ppt_bridge.mm" -o "$build_dir/ppt_bridge.o"

xcrun clang++ -arch arm64 -bundle -O2 \
  "$build_dir/ppt_equation_object.o" "$build_dir/ppt_transport.o" "$build_dir/ppt_bridge.o" \
  -framework AppKit -framework Foundation -framework CoreFoundation -framework CoreGraphics \
  -o "$program"

rm -f "$build_dir/ppt_equation_object.o" "$build_dir/ppt_transport.o" "$build_dir/ppt_bridge.o"

if [[ -d "/Applications/Microsoft PowerPoint.app/Contents/Frameworks" ]]; then
  "$root/scripts/run_tests.sh" --build-registry "$standalone_reg"
  cp "$standalone_reg" "$registry"
fi

codesign --force --sign - "$bundle"
codesign --verify --strict --verbose=2 "$bundle"
file "$program"
shasum -a 256 "$program"
if [[ -f "$standalone_reg" ]]; then
  shasum -a 256 "$standalone_reg"
fi
