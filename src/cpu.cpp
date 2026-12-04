#include <cstddef>
#include <cstdint>
#include <cstring>

namespace {
constexpr uint32_t ram_base = 0x80000000;
constexpr uint32_t ram_size = 64 * 1024 * 1024;
constexpr uint32_t uart_base = 0x10000000;
constexpr uint32_t clint_base = 0x11000000;
constexpr std::size_t output_capacity = 65536;
constexpr std::size_t input_capacity = 4096;

struct Cpu {
    uint8_t ram[ram_size]{};
    uint32_t reg[32]{};
    uint32_t pc = ram_base;
    char output[output_capacity]{};
    std::size_t output_begin = 0;
    std::size_t output_end = 0;
    uint32_t reservation = 0;
    bool reservation_valid = false;
    bool linux_mode = false;
    uint32_t privilege = 3;
    uint32_t mstatus = 0, mie = 0, mip = 0, mtvec = 0, mscratch = 0;
    uint32_t mepc = 0, mcause = 0, mtval = 0, mcounteren = 0;
    uint64_t cycles = 0, time = 0, timecmp = UINT64_MAX;
    uint32_t trap_cause = 2, trap_value = 0;
    uint32_t instruction = 0;
    uint8_t uart_lcr = 0, uart_ier = 0, uart_dll = 0, uart_dlm = 0;
    uint8_t input[input_capacity]{};
    std::size_t input_begin = 0, input_end = 0;
    const char* error = "";
    bool halted = false;
};

Cpu cpu;

uint32_t sign_extend(uint32_t value, unsigned bits) {
    const uint32_t sign = uint32_t{1} << (bits - 1);
    return (value ^ sign) - sign;
}

int64_t signed32(uint32_t value) {
    return value < 0x80000000u ? value : int64_t{value} - 0x100000000LL;
}

uint32_t arithmetic_right(uint32_t value, unsigned shift) {
    if (shift == 0) return value;
    return (value >> shift) | ((value & 0x80000000u) ? (~uint32_t{0} << (32 - shift)) : 0);
}

bool fault(const char* message) {
    cpu.error = message;
    cpu.trap_cause = 2;
    cpu.trap_value = cpu.instruction;
    return false;
}

bool memory_fault(const char* message, uint32_t cause, uint32_t address) {
    cpu.error = message;
    cpu.trap_cause = cause;
    cpu.trap_value = address;
    return false;
}

bool read_memory(uint32_t address, unsigned size, uint32_t& value, bool instruction = false) {
    if ((address & (size - 1)) != 0)
        return memory_fault("misaligned load", instruction ? 0 : 4, address);
    if (cpu.linux_mode && size == 1 && address >= uart_base && address < uart_base + 8) {
        switch (address - uart_base) {
        case 0:
            if (cpu.uart_lcr & 0x80) value = cpu.uart_dll;
            else if (cpu.input_begin != cpu.input_end) value = cpu.input[cpu.input_begin++ % input_capacity];
            else value = 0;
            break;
        case 1: value = (cpu.uart_lcr & 0x80) ? cpu.uart_dlm : cpu.uart_ier; break;
        case 2: value = (cpu.uart_ier & 1) && cpu.input_begin != cpu.input_end ? 4 : 1; break;
        case 3: value = cpu.uart_lcr; break;
        case 5: value = 0x60 | (cpu.input_begin != cpu.input_end ? 1 : 0); break;
        default: value = 0; break;
        }
        return true;
    }
    if (address == uart_base + 5 && size == 1) {
        value = 0x60; return true;
    }
    if (cpu.linux_mode && size == 4) {
        switch (address) {
        case clint_base: value = (cpu.mip >> 3) & 1; return true;
        case clint_base + 0x4000: value = static_cast<uint32_t>(cpu.timecmp); return true;
        case clint_base + 0x4004: value = static_cast<uint32_t>(cpu.timecmp >> 32); return true;
        case clint_base + 0xbff8: value = static_cast<uint32_t>(cpu.time); return true;
        case clint_base + 0xbffc: value = static_cast<uint32_t>(cpu.time >> 32); return true;
        }
    }
    if (address < ram_base || address - ram_base > ram_size - size)
        return memory_fault("load outside RAM", instruction ? 1 : 5, address);
    value = 0;
    const uint32_t offset = address - ram_base;
    for (unsigned i = 0; i < size; ++i) value |= uint32_t{cpu.ram[offset + i]} << (i * 8);
    return true;
}

bool write_memory(uint32_t address, unsigned size, uint32_t value) {
    if ((address & (size - 1)) != 0) return memory_fault("misaligned store", 6, address);
    if (cpu.linux_mode && size == 1 && address >= uart_base && address < uart_base + 8) {
        switch (address - uart_base) {
        case 0:
            if (cpu.uart_lcr & 0x80) { cpu.uart_dll = static_cast<uint8_t>(value); return true; }
            break;
        case 1:
            if (cpu.uart_lcr & 0x80) cpu.uart_dlm = static_cast<uint8_t>(value);
            else cpu.uart_ier = static_cast<uint8_t>(value);
            return true;
        case 3: cpu.uart_lcr = static_cast<uint8_t>(value); return true;
        default: return true;
        }
    }
    if (address == uart_base && size == 1) {
        if (cpu.output_end - cpu.output_begin == output_capacity)
            return fault("serial output buffer full");
        cpu.output[cpu.output_end++ % output_capacity] = static_cast<char>(value);
        return true;
    }
    if (cpu.linux_mode && size == 4) {
        switch (address) {
        case clint_base:
            cpu.mip = (cpu.mip & ~(1u << 3)) | ((value & 1) << 3);
            return true;
        case clint_base + 0x4000: cpu.timecmp = (cpu.timecmp & 0xffffffff00000000ULL) | value; return true;
        case clint_base + 0x4004: cpu.timecmp = (cpu.timecmp & 0xffffffffULL) | (uint64_t{value} << 32); return true;
        case clint_base + 0xbff8: cpu.time = (cpu.time & 0xffffffff00000000ULL) | value; return true;
        case clint_base + 0xbffc: cpu.time = (cpu.time & 0xffffffffULL) | (uint64_t{value} << 32); return true;
        case 0x11100000:
            if (value == 0x5555) { cpu.halted = true; return true; }
            return fault("unsupported system reset");
        }
    }
    if (address < ram_base || address - ram_base > ram_size - size)
        return memory_fault("store outside RAM", 7, address);
    cpu.reservation_valid = false;
    const uint32_t offset = address - ram_base;
    for (unsigned i = 0; i < size; ++i) cpu.ram[offset + i] = static_cast<uint8_t>(value >> (i * 8));
    return true;
}

uint32_t pending_interrupts() {
    return (cpu.mip & ~(1u << 7)) | (cpu.time >= cpu.timecmp ? (1u << 7) : 0);
}

bool read_csr(unsigned csr, uint32_t& value) {
    switch (csr) {
    case 0x300: value = cpu.mstatus; return true;
    case 0x301: value = 0x40001101; return true;
    case 0x304: value = cpu.mie; return true;
    case 0x305: value = cpu.mtvec; return true;
    case 0x306: value = cpu.mcounteren; return true;
    case 0x340: value = cpu.mscratch; return true;
    case 0x341: value = cpu.mepc; return true;
    case 0x342: value = cpu.mcause; return true;
    case 0x343: value = cpu.mtval; return true;
    case 0x344: value = pending_interrupts(); return true;
    case 0xb00: case 0xb02: case 0xc00: case 0xc02: value = static_cast<uint32_t>(cpu.cycles); return true;
    case 0xb80: case 0xb82: case 0xc80: case 0xc82: value = static_cast<uint32_t>(cpu.cycles >> 32); return true;
    case 0xc01: value = static_cast<uint32_t>(cpu.time); return true;
    case 0xc81: value = static_cast<uint32_t>(cpu.time >> 32); return true;
    case 0xf11: case 0xf12: case 0xf13: case 0xf14: value = 0; return true;
    default: return false;
    }
}

bool write_csr(unsigned csr, uint32_t value) {
    switch (csr) {
    case 0x300: cpu.mstatus = value; return true;
    case 0x301: return true;
    case 0x304: cpu.mie = value; return true;
    case 0x305: cpu.mtvec = value; return true;
    case 0x306: cpu.mcounteren = value; return true;
    case 0x340: cpu.mscratch = value; return true;
    case 0x341: cpu.mepc = value & ~uint32_t{3}; return true;
    case 0x342: cpu.mcause = value; return true;
    case 0x343: cpu.mtval = value; return true;
    case 0x344: cpu.mip = value & (1u << 3); return true;
    case 0xb00: case 0xb02: cpu.cycles = (cpu.cycles & 0xffffffff00000000ULL) | value; return true;
    case 0xb80: case 0xb82: cpu.cycles = (cpu.cycles & 0xffffffffULL) | (uint64_t{value} << 32); return true;
    default: return false;
    }
}

void enter_trap(uint32_t cause, uint32_t value) {
    cpu.mepc = cpu.pc;
    cpu.mcause = cause;
    cpu.mtval = value;
    const uint32_t previous_ie = (cpu.mstatus >> 3) & 1;
    cpu.mstatus = (cpu.mstatus & ~((3u << 11) | (1u << 7) | (1u << 3))) |
                  (cpu.privilege << 11) | (previous_ie << 7);
    cpu.privilege = 3;
    cpu.pc = cpu.mtvec & ~uint32_t{3};
    if ((cause >> 31) && (cpu.mtvec & 3) == 1) cpu.pc += 4 * (cause & 0x7fffffffu);
    cpu.reservation_valid = false;
    cpu.error = "";
}

bool step() {
    if ((cpu.pc & 3) != 0) return memory_fault("misaligned instruction", 0, cpu.pc);
    uint32_t insn;
    if (!read_memory(cpu.pc, 4, insn, true)) return false;
    cpu.instruction = insn;
    const uint32_t opcode = insn & 0x7f;
    const unsigned rd = (insn >> 7) & 31;
    const unsigned funct3 = (insn >> 12) & 7;
    const unsigned rs1 = (insn >> 15) & 31;
    const unsigned rs2 = (insn >> 20) & 31;
    const unsigned funct7 = insn >> 25;
    const uint32_t a = cpu.reg[rs1], b = cpu.reg[rs2];
    const uint32_t imm_i = sign_extend(insn >> 20, 12);
    uint32_t next = cpu.pc + 4, result = 0;
    bool writes = true;

    switch (opcode) {
    case 0x37: result = insn & 0xfffff000u; break;
    case 0x17: result = cpu.pc + (insn & 0xfffff000u); break;
    case 0x6f: {
        const uint32_t imm = ((insn >> 31) << 20) | (((insn >> 12) & 0xff) << 12) |
                             (((insn >> 20) & 1) << 11) | (((insn >> 21) & 0x3ff) << 1);
        result = next;
        next = cpu.pc + sign_extend(imm, 21);
        break;
    }
    case 0x67:
        if (funct3 != 0) return fault("illegal instruction");
        result = next;
        next = (a + imm_i) & ~uint32_t{1};
        break;
    case 0x63: {
        const uint32_t imm = ((insn >> 31) << 12) | (((insn >> 7) & 1) << 11) |
                             (((insn >> 25) & 0x3f) << 5) | (((insn >> 8) & 15) << 1);
        bool take;
        switch (funct3) {
        case 0: take = a == b; break;
        case 1: take = a != b; break;
        case 4: take = signed32(a) < signed32(b); break;
        case 5: take = signed32(a) >= signed32(b); break;
        case 6: take = a < b; break;
        case 7: take = a >= b; break;
        default: return fault("illegal instruction");
        }
        if (take) next = cpu.pc + sign_extend(imm, 13);
        writes = false;
        break;
    }
    case 0x03: {
        unsigned size;
        switch (funct3) {
        case 0: case 4: size = 1; break;
        case 1: case 5: size = 2; break;
        case 2: size = 4; break;
        default: return fault("illegal instruction");
        }
        if (!read_memory(a + imm_i, size, result)) return false;
        if (funct3 == 0 || funct3 == 1) result = sign_extend(result, size * 8);
        break;
    }
    case 0x23: {
        const uint32_t imm = sign_extend(((insn >> 25) << 5) | ((insn >> 7) & 31), 12);
        unsigned size;
        switch (funct3) {
        case 0: size = 1; break;
        case 1: size = 2; break;
        case 2: size = 4; break;
        default: return fault("illegal instruction");
        }
        if (!write_memory(a + imm, size, b)) return false;
        writes = false;
        break;
    }
    case 0x13:
        switch (funct3) {
        case 0: result = a + imm_i; break;
        case 2: result = signed32(a) < signed32(imm_i); break;
        case 3: result = a < imm_i; break;
        case 4: result = a ^ imm_i; break;
        case 6: result = a | imm_i; break;
        case 7: result = a & imm_i; break;
        case 1:
            if (funct7 != 0) return fault("illegal instruction");
            result = a << rs2;
            break;
        case 5:
            if (funct7 == 0) result = a >> rs2;
            else if (funct7 == 0x20) result = arithmetic_right(a, rs2);
            else return fault("illegal instruction");
            break;
        default: return fault("illegal instruction");
        }
        break;
    case 0x33:
        if (funct7 == 1) {
            switch (funct3) {
            case 0: result = static_cast<uint32_t>(uint64_t{a} * b); break;
            case 1: result = static_cast<uint32_t>(static_cast<uint64_t>(signed32(a) * signed32(b)) >> 32); break;
            case 2: result = static_cast<uint32_t>(static_cast<uint64_t>(signed32(a) * int64_t{b}) >> 32); break;
            case 3: result = static_cast<uint32_t>((uint64_t{a} * b) >> 32); break;
            case 4: result = b == 0 ? 0xffffffffu : static_cast<uint32_t>(signed32(a) / signed32(b)); break;
            case 5: result = b == 0 ? 0xffffffffu : a / b; break;
            case 6: result = b == 0 ? a : static_cast<uint32_t>(signed32(a) % signed32(b)); break;
            case 7: result = b == 0 ? a : a % b; break;
            }
            break;
        }
        if (funct7 != 0 && !(funct7 == 0x20 && (funct3 == 0 || funct3 == 5)))
            return fault("unsupported or illegal instruction");
        switch (funct3) {
        case 0: result = funct7 == 0x20 ? a - b : a + b; break;
        case 1: result = a << (b & 31); break;
        case 2: result = signed32(a) < signed32(b); break;
        case 3: result = a < b; break;
        case 4: result = a ^ b; break;
        case 5: result = funct7 == 0x20 ? arithmetic_right(a, b & 31) : a >> (b & 31); break;
        case 6: result = a | b; break;
        case 7: result = a & b; break;
        }
        break;
    case 0x2f: {
        if (funct3 != 2) return fault("unsupported or illegal atomic instruction");
        const unsigned operation = insn >> 27;
        if (operation == 2 && rs2 != 0) return fault("illegal load-reserved instruction");
        if (operation != 0 && operation != 1 && operation != 2 && operation != 3 &&
            operation != 4 && operation != 8 && operation != 12 && operation != 16 &&
            operation != 20 && operation != 24 && operation != 28)
            return fault("unsupported or illegal atomic instruction");
        if ((a & 3) != 0) return memory_fault("misaligned atomic access", operation == 2 ? 4 : 6, a);
        if (a < ram_base || a - ram_base > ram_size - 4)
            return memory_fault("atomic access outside RAM", operation == 2 ? 5 : 7, a);
        if (operation == 3) {
            const bool success = cpu.reservation_valid && cpu.reservation == a;
            cpu.reservation_valid = false;
            result = success ? 0 : 1;
            if (success && !write_memory(a, 4, b)) return false;
            break;
        }
        uint32_t old;
        if (!read_memory(a, 4, old)) return false;
        result = old;
        if (operation == 2) {
            cpu.reservation = a;
            cpu.reservation_valid = true;
            break;
        }
        uint32_t value;
        switch (operation) {
        case 0: value = old + b; break;
        case 1: value = b; break;
        case 4: value = old ^ b; break;
        case 8: value = old | b; break;
        case 12: value = old & b; break;
        case 16: value = signed32(old) < signed32(b) ? old : b; break;
        case 20: value = signed32(old) > signed32(b) ? old : b; break;
        case 24: value = old < b ? old : b; break;
        case 28: value = old > b ? old : b; break;
        default: return fault("unsupported or illegal atomic instruction");
        }
        if (!write_memory(a, 4, value)) return false;
        break;
    }
    case 0x0f:
        if (funct3 != 0 && funct3 != 1) return fault("unsupported or illegal instruction");
        writes = false;
        break;
    case 0x73: {
        if (!cpu.linux_mode) {
            if (insn != 0x00100073) return fault("unsupported system instruction");
            cpu.halted = true;
            writes = false;
            break;
        }
        if (funct3 == 0) {
            writes = false;
            if (insn == 0x00000073) return memory_fault("environment call", cpu.privilege == 3 ? 11 : 8, 0);
            if (insn == 0x00100073) return memory_fault("breakpoint", 3, cpu.pc);
            if (insn == 0x10500073 && cpu.privilege == 3) break;
            if (insn != 0x30200073 || cpu.privilege != 3) return fault("unsupported system instruction");
            const uint32_t target_privilege = (cpu.mstatus >> 11) & 3;
            if (target_privilege != 0 && target_privilege != 3) return fault("unsupported privilege mode");
            cpu.privilege = target_privilege;
            const uint32_t previous_ie = (cpu.mstatus >> 7) & 1;
            cpu.mstatus = (cpu.mstatus & ~((3u << 11) | (1u << 3))) | (previous_ie << 3) | (1u << 7);
            next = cpu.mepc;
            break;
        }
        if (funct3 == 4) return fault("illegal CSR instruction");
        const unsigned csr = insn >> 20;
        if (cpu.privilege < ((csr >> 8) & 3)) return fault("insufficient CSR privilege");
        uint32_t old;
        if (!read_csr(csr, old)) return fault("unsupported CSR");
        const uint32_t operand = funct3 >= 5 ? rs1 : a;
        const bool write = (funct3 & 3) == 1 || rs1 != 0;
        uint32_t value = operand;
        if ((funct3 & 3) == 2) value = old | operand;
        if ((funct3 & 3) == 3) value = old & ~operand;
        if (write && (((csr >> 10) & 3) == 3 || !write_csr(csr, value)))
            return fault("read-only or unsupported CSR");
        result = old;
        break;
    }
    default: return fault("unsupported or illegal instruction");
    }
    if ((next & 3) != 0) return memory_fault("misaligned instruction target", 0, next);
    if (writes && rd != 0) cpu.reg[rd] = result;
    cpu.pc = next;
    return true;
}
}

extern "C" {
void vm_reset() {
    std::memset(cpu.ram, 0, sizeof(cpu.ram));
    std::memset(cpu.reg, 0, sizeof(cpu.reg));
    cpu.pc = ram_base;
    cpu.output_begin = cpu.output_end = 0;
    cpu.reservation = 0;
    cpu.reservation_valid = false;
    cpu.linux_mode = false;
    cpu.privilege = 3;
    cpu.mstatus = cpu.mie = cpu.mip = cpu.mtvec = cpu.mscratch = 0;
    cpu.mepc = cpu.mcause = cpu.mtval = cpu.mcounteren = 0;
    cpu.cycles = cpu.time = 0;
    cpu.timecmp = UINT64_MAX;
    cpu.trap_cause = 2;
    cpu.trap_value = cpu.instruction = 0;
    cpu.uart_lcr = cpu.uart_ier = cpu.uart_dll = cpu.uart_dlm = 0;
    cpu.input_begin = cpu.input_end = 0;
    cpu.error = "";
    cpu.halted = false;
}

int vm_load(const uint8_t* image, std::size_t size) {
    if (image == nullptr || size == 0 || size > ram_size) return 0;
    vm_reset();
    std::memcpy(cpu.ram, image, size);
    return 1;
}

int vm_boot(const uint8_t* image, std::size_t size, const uint8_t* dtb, std::size_t dtb_size) {
    constexpr uint32_t dtb_offset = ram_size - 16384;
    if (!image || !dtb || size == 0 || size > dtb_offset || dtb_size < 40 || dtb_size > 16384 ||
        dtb[0] != 0xd0 || dtb[1] != 0x0d || dtb[2] != 0xfe || dtb[3] != 0xed) return 0;
    const uint32_t dtb_total = (uint32_t{dtb[4]} << 24) | (uint32_t{dtb[5]} << 16) |
                               (uint32_t{dtb[6]} << 8) | dtb[7];
    if (dtb_total < 40 || dtb_total > dtb_size) return 0;
    vm_reset();
    std::memcpy(cpu.ram, image, size);
    std::memcpy(cpu.ram + dtb_offset, dtb, dtb_size);
    cpu.reg[10] = 0;
    cpu.reg[11] = ram_base + dtb_offset;
    cpu.linux_mode = true;
    return 1;
}

void vm_advance_time(uint32_t microseconds) { cpu.time += microseconds; }

int vm_input_write(uint8_t byte) {
    if (cpu.input_end - cpu.input_begin == input_capacity) return 0;
    cpu.input[cpu.input_end++ % input_capacity] = byte;
    return 1;
}

uint32_t vm_input_available() {
    return static_cast<uint32_t>(input_capacity - (cpu.input_end - cpu.input_begin));
}

// 0: still running, 1: halted, -1: fault.
int vm_step(uint32_t count) {
    if (cpu.error[0]) return -1;
    if (cpu.halted) return 1;
    for (uint32_t i = 0; i < count; ++i) {
        if (cpu.linux_mode && (cpu.privilege != 3 || (cpu.mstatus & 8))) {
            const uint32_t pending = pending_interrupts() & cpu.mie;
            if (pending & (1u << 3)) enter_trap(0x80000003u, 0);
            else if (pending & (1u << 7)) enter_trap(0x80000007u, 0);
        }
        ++cpu.cycles;
        if (!step()) {
            if (!cpu.linux_mode || (cpu.mtvec & ~uint32_t{3}) < ram_base ||
                (cpu.mtvec & ~uint32_t{3}) - ram_base >= ram_size) return -1;
            enter_trap(cpu.trap_cause, cpu.trap_value);
        }
        if (cpu.halted) return 1;
    }
    return 0;
}

int vm_output_read() {
    if (cpu.output_begin == cpu.output_end) return -1;
    return static_cast<unsigned char>(cpu.output[cpu.output_begin++ % output_capacity]);
}

const char* vm_error() { return cpu.error; }
uint32_t vm_pc() { return cpu.pc; }
uint32_t vm_instruction() { return cpu.instruction; }
}
