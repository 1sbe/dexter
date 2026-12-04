#include <cassert>
#include <cstdint>
#include <cstdio>
#include <utility>
#include <vector>

extern "C" {
int vm_load(const uint8_t*, std::size_t);
int vm_boot(const uint8_t*, std::size_t, const uint8_t*, std::size_t);
int vm_input_write(uint8_t);
uint32_t vm_input_available();
int vm_step(uint32_t);
int vm_output_read();
const char* vm_error();
uint32_t vm_pc();
}

static std::vector<uint8_t> image(std::initializer_list<uint32_t> words) {
    std::vector<uint8_t> bytes;
    for (uint32_t word : words)
        for (int i = 0; i < 4; ++i) bytes.push_back(static_cast<uint8_t>(word >> (8 * i)));
    return bytes;
}

static void load(const std::vector<uint8_t>& bytes) {
    assert(vm_load(bytes.data(), bytes.size()) == 1);
}

static uint32_t reg_op(unsigned funct7, unsigned rs2, unsigned rs1, unsigned funct3, unsigned rd) {
    return (funct7 << 25) | (rs2 << 20) | (rs1 << 15) | (funct3 << 12) | (rd << 7) | 0x33;
}

static uint32_t atomic(unsigned operation, unsigned rs2, unsigned rs1, unsigned rd) {
    return (operation << 27) | (rs2 << 20) | (rs1 << 15) | (2 << 12) | (rd << 7) | 0x2f;
}

static uint32_t serial(unsigned rs2) {
    return (rs2 << 20) | (1 << 15) | 0x23;
}

int main() {
    // Load UART base, write "A", halt.
    load(image({0x100000b7, 0x04100113, 0x00208023, 0x00100073}));
    assert(vm_step(2) == 0);
    assert(vm_step(10) == 1);
    assert(vm_output_read() == 'A');
    assert(vm_output_read() == -1);
    assert(vm_step(1) == 1);

    // Store and sign-extend a byte, compare with -1, then emit the loaded byte.
    load(image({0x800000b7, 0xfff00113, 0x04208023, 0x04008183,
                0x00219463, 0x10000237, 0x00320023, 0x00100073}));
    assert(vm_step(20) == 1);
    assert(vm_output_read() == 255);

    // Multiplication, division, signed overflow and division by zero.
    load(image({0x100000b7, 0xff700113, 0x00300193,
                reg_op(1, 3, 2, 0, 4), serial(4),
                reg_op(1, 3, 2, 1, 4), serial(4),
                reg_op(1, 3, 2, 2, 4), serial(4),
                reg_op(1, 3, 2, 3, 4), serial(4),
                reg_op(1, 3, 2, 4, 4), serial(4),
                reg_op(1, 3, 2, 5, 4), serial(4),
                reg_op(1, 3, 2, 6, 4), serial(4),
                reg_op(1, 3, 2, 7, 4), serial(4),
                reg_op(1, 0, 2, 4, 4), serial(4),
                reg_op(1, 0, 2, 6, 4), serial(4),
                0x80000137, 0xfff00193,
                reg_op(1, 3, 2, 4, 4), 0x01825213, serial(4),
                reg_op(1, 3, 2, 6, 4), serial(4),
                0x00100073}));
    assert(vm_step(100) == 1);
    for (int expected : {229, 255, 255, 2, 253, 82, 0, 1, 255, 247, 128, 0})
        assert(vm_output_read() == expected);
    assert(vm_output_read() == -1);

    // LR/SC succeeds once, then fails; AMOADD returns the previous value.
    load(image({0x800000b7, 0x08008093, 0x04100113, 0x0020a023,
                atomic(2, 0, 1, 3), 0x04200213,
                atomic(3, 4, 1, 5), atomic(3, 4, 1, 6),
                atomic(0, 4, 1, 7), 0x0000a403, 0x100000b7,
                serial(3), serial(5), serial(6), serial(7), serial(8),
                0x00100073}));
    assert(vm_step(100) == 1);
    for (int expected : {65, 0, 1, 66, 132}) assert(vm_output_read() == expected);
    assert(vm_output_read() == -1);

    // An intervening store invalidates a reservation.
    load(image({0x800000b7, 0x08008093, atomic(2, 0, 1, 3),
                0x0000a023, atomic(3, 0, 1, 4),
                0x100000b7, serial(4), 0x00100073}));
    assert(vm_step(100) == 1);
    assert(vm_output_read() == 1);

    for (const auto& test : {std::pair{0u, 245}, std::pair{1u, 5},
                             std::pair{4u, 245}, std::pair{8u, 245},
                             std::pair{12u, 0}, std::pair{16u, 240},
                             std::pair{20u, 5}, std::pair{24u, 5},
                             std::pair{28u, 240}}) {
        load(image({0x800000b7, 0x08008093, 0xff000113, 0x0020a023,
                    0x00500213, atomic(test.first, 4, 1, 3), 0x0000a403,
                    0x100000b7, serial(3), serial(8), 0x00100073}));
        assert(vm_step(30) == 1);
        assert(vm_output_read() == 240);
        assert(vm_output_read() == test.second);
    }

    load(image({0x800000b7, 0x00108093, atomic(2, 0, 1, 3)}));
    assert(vm_step(3) == -1);
    load(image({0x800000b7, atomic(2, 1, 1, 3)}));
    assert(vm_step(2) == -1);

    // A branch to a two-byte-aligned target is not valid without the C extension.
    load(image({0x00000163}));
    assert(vm_step(1) == -1);
    assert(vm_pc() == 0x80000000u);
    assert(vm_error()[0] != '\0');

    load(image({0xffffffff}));
    assert(vm_step(1) == -1);
    assert(vm_step(1) == -1);
    assert(vm_load(nullptr, 1) == 0);
    assert(vm_load(reinterpret_cast<const uint8_t*>(""), 0) == 0);

    // Machine-mode ecall enters a handler, which advances mepc and returns.
    const auto machine = image({
        0x800000b7, 0x04008093, 0x30509073, 0x00000073,
        0x100000b7, 0x05800113, 0x00208023, 0x0000006f,
        0x00000013, 0x00000013, 0x00000013, 0x00000013,
        0x00000013, 0x00000013, 0x00000013, 0x00000013,
        0x342021f3, 0x100002b7, 0x00328023, 0x34102273,
        0x00420213, 0x34121073, 0x30200073,
    });
    std::vector<uint8_t> dtb(40);
    dtb[0] = 0xd0; dtb[1] = 0x0d; dtb[2] = 0xfe; dtb[3] = 0xed; dtb[7] = 40;
    assert(vm_boot(machine.data(), machine.size(), dtb.data(), dtb.size()) == 1);
    assert(vm_step(50) == 0);
    assert(vm_output_read() == 11);
    assert(vm_output_read() == 'X');
    assert(vm_output_read() == -1);

    const auto serial_input = image({0x100000b7, 0x0050c103, 0x00208023,
                                     0x0000c103, 0x00208023, 0x0000006f});
    assert(vm_boot(serial_input.data(), serial_input.size(), dtb.data(), dtb.size()) == 1);
    assert(vm_input_write('Z') == 1);
    assert(vm_input_available() == 4095);
    assert(vm_step(10) == 0);
    assert(vm_output_read() == 0x61);
    assert(vm_output_read() == 'Z');
    assert(vm_input_available() == 4096);
    dtb[0] = 0;
    assert(vm_boot(machine.data(), machine.size(), dtb.data(), dtb.size()) == 0);
    std::puts("CPU tests passed");
}
