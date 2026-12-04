CXX ?= c++
EMXX ?= em++
CXXFLAGS := -std=c++17 -Wall -Wextra -Wpedantic -O2

.PHONY: all linux test test-linux clean

all: build/dexter.js

build:
	mkdir -p build

build/dexter.js: src/cpu.cpp Makefile | build
	$(EMXX) $(CXXFLAGS) $< -o $@ -sMODULARIZE=1 -sEXPORT_ES6=1 \
		-sENVIRONMENT=web,node -sALLOW_MEMORY_GROWTH=1 \
		-sEXPORTED_RUNTIME_METHODS='["HEAPU8"]' \
		-sEXPORTED_FUNCTIONS='["_vm_reset","_vm_load","_vm_boot","_vm_advance_time","_vm_input_write","_vm_input_available","_vm_step","_vm_output_read","_vm_error","_vm_pc","_malloc","_free"]'

build/guest:
	mkdir -p build/guest

build/guest/linux.zip: | build/guest
	curl -fL https://raw.githubusercontent.com/cnlohr/mini-rv32ima-images/7da8c6e486b7d510426b5c2283cd338abcf04eb7/images/linux-6.1.14-rv32nommu-cnl-1.zip -o $@.tmp
	echo 'add651195348b538c309becb39c5f8ef4f9d15ec275a2954b02016fc38091393  $@.tmp' | sha256sum -c -
	mv $@.tmp $@

build/guest/Image: build/guest/linux.zip
	unzip -p $< Image > $@.tmp
	mv $@.tmp $@

build/guest/guest.dtb: | build/guest
	curl -fL https://raw.githubusercontent.com/cnlohr/mini-rv32ima/84858f58cb41899705e2ff2d6ee3b2d5c0795bfe/mini-rv32ima/sixtyfourmb.dtb -o $@.tmp
	echo '0a840b89dc793b0e9d781b69e0c2df7640747708dd2e212acd9667da6c1760d8  $@.tmp' | sha256sum -c -
	mv $@.tmp $@

linux: all build/guest/Image build/guest/guest.dtb

build/cpu-test: src/cpu.cpp tests/cpu_test.cpp | build
	$(CXX) $(CXXFLAGS) $^ -o $@

build/linux-boot-test: src/cpu.cpp tests/linux_boot.cpp | build
	$(CXX) $(CXXFLAGS) $^ -o $@

test: build/cpu-test build/dexter.js
	./build/cpu-test
	node tests/wasm_test.mjs
	node --experimental-vm-modules tests/browser_test.mjs

test-linux: linux build/linux-boot-test
	./build/linux-boot-test build/guest/Image build/guest/guest.dtb
	node tests/linux_wasm_test.mjs build/guest/Image build/guest/guest.dtb
	node --experimental-vm-modules tests/browser_test.mjs --linux

clean:
	rm -f build/cpu-test build/dexter.js build/dexter.wasm
