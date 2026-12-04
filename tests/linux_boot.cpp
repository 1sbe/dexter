#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

extern "C" {
int vm_boot(const uint8_t*, std::size_t, const uint8_t*, std::size_t);
void vm_advance_time(uint32_t);
int vm_input_write(uint8_t);
int vm_step(uint32_t);
int vm_output_read();
const char* vm_error();
uint32_t vm_pc();
uint32_t vm_instruction();
}

static std::vector<uint8_t> read_file(const char* path) {
    std::ifstream file(path, std::ios::binary);
    if (!file) return {};
    return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}

int main(int argc, char** argv) {
    if (argc != 3) {
        std::fprintf(stderr, "Usage: %s kernel-image device-tree\n", argv[0]);
        return 2;
    }
    const auto kernel = read_file(argv[1]);
    const auto dtb = read_file(argv[2]);
    if (!vm_boot(kernel.data(), kernel.size(), dtb.data(), dtb.size())) {
        std::fprintf(stderr, "Failed to load kernel or device tree\n");
        return 1;
    }
    std::string output;
    bool sent = false;
    bool logged_in = false;
    for (unsigned batch = 0; batch < 20000; ++batch) {
        vm_advance_time(1000);
        const int result = vm_step(50000);
        for (int c; (c = vm_output_read()) != -1;) {
            std::putchar(c);
            output.push_back(static_cast<char>(c));
        }
        std::fflush(stdout);
        if (output.find("Kernel panic") != std::string::npos) {
            std::fprintf(stderr, "Guest kernel panicked\n");
            return 1;
        }
        if (!logged_in && output.find("login: ") != std::string::npos) {
            for (char c : std::string("root\n")) {
                if (!vm_input_write(static_cast<uint8_t>(c))) {
                    std::fprintf(stderr, "Serial input buffer full\n");
                    return 1;
                }
            }
            logged_in = true;
        }
        if (!sent && output.find("# ") != std::string::npos) {
            for (char c : std::string("echo DEXTER_BOOT_OK\n")) {
                if (!vm_input_write(static_cast<uint8_t>(c))) {
                    std::fprintf(stderr, "Serial input buffer full\n");
                    return 1;
                }
            }
            sent = true;
        }
        if (sent && output.find("\nDEXTER_BOOT_OK") != std::string::npos) return 0;
        if (result != 0) {
            std::fprintf(stderr, "VM stopped (%d) at %08x, instruction %08x: %s\n",
                         result, vm_pc(), vm_instruction(), vm_error());
            return 1;
        }
        if (output.size() > 1024 * 1024) {
            std::fprintf(stderr, "Excessive guest output\n");
            return 1;
        }
    }
    std::fprintf(stderr, "Timed out at %08x, instruction %08x\n", vm_pc(), vm_instruction());
    return 1;
}
