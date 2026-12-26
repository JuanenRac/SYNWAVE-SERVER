// =============================================================================
// SYNWAVE - tests/hmi/screen_double.cpp
// Copyright (C) 2026 JuanenRac (Electro Hobby 3D) <electrohobby3d@gmail.com>
// GPL-3.0-or-later - see LICENSE
// =============================================================================
// The screen for the end to end test of the USB link: the code of SYNWAVE-HMI itself (core/panel_link.hpp) on the far
// side of a pseudo terminal, which the bridge opens as it opens the real port. Linux only.
//   g++ -std=c++17 -I <SYNWAVE-HMI>/core tests/hmi/screen_double.cpp -o screen-double
// It reads orders from its input (mute, list NAME, get PATH, clock, send TYPE ID JSON, quit) and writes one JSON line for what it shows.
#include <fcntl.h>
#include <poll.h>
#include <stdlib.h>
#include <termios.h>
#include <unistd.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>

#include "clock_view.hpp"
#include "panel_link.hpp"

using namespace synwave::hmi;

namespace {

std::uint64_t now_ms() {
    using namespace std::chrono;
    return static_cast<std::uint64_t>(duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count());
}

const char* mute_name(MuteStatus status) {
    switch (status) {
        case MuteStatus::None: return "none";
        case MuteStatus::Pending: return "pending";
        case MuteStatus::Accepted: return "accepted";
        case MuteStatus::InProgress: return "in_progress";
        case MuteStatus::Completed: return "completed";
        case MuteStatus::Rejected: return "rejected";
        case MuteStatus::Failed: return "failed";
        default: return "unconfirmed";
    }
}

const char* list_name(ListState state) {
    switch (state) {
        case ListState::Waiting: return "waiting";
        case ListState::Ready: return "ready";
        case ListState::Unavailable: return "unavailable";
        default: return "idle";
    }
}

const char* leds_name(EquipmentState state) {
    switch (state) {
        case EquipmentState::Standby: return "standby";
        case EquipmentState::Transmitting: return "transmitting";
        case EquipmentState::RfMuted: return "rf_muted";
        case EquipmentState::Alarm: return "alarm";
        default: return "unknown";
    }
}

void say(const std::string& line) {
    std::fputs((line + "\n").c_str(), stdout);
    std::fflush(stdout);
}

}  // namespace

int main() {
    const int master = posix_openpt(O_RDWR | O_NOCTTY);
    if (master < 0 || grantpt(master) != 0 || unlockpt(master) != 0) {
        return 1;
    }
    const std::string name = ptsname(master);
    // kept open and raw, so that nothing is echoed before the bridge sets the port and the pair lives between its visits
    const int slave = open(name.c_str(), O_RDWR | O_NOCTTY);
    termios tio{};
    if (slave < 0 || tcgetattr(slave, &tio) != 0) {
        return 1;
    }
    cfmakeraw(&tio);
    tcsetattr(slave, TCSANOW, &tio);
    fcntl(master, F_SETFL, O_NONBLOCK);
    say("{\"port\":" + json::quote(name) + "}");

    PanelLink panel;
    usb::Channel api;  // the pages of the screen, which holds no token
    panel.set_api(&api);
    std::uint32_t asked = 0;
    bool clock_asked = false;  // the answer is read as the clock page reads it
    FrameReader extra;  // what a newer screen would read: the messages this one does not know
    std::string orders;
    std::uint16_t sequence = 40000;
    std::uint64_t said_at = 0;
    const auto put = [master](const std::string& bytes) {
        std::size_t sent = 0;
        while (sent < bytes.size()) {
            const ssize_t n = write(master, bytes.data() + sent, bytes.size() - sent);
            if (n <= 0) {
                break;  // nobody reads: the bytes are dropped, as the screen does
            }
            sent += static_cast<std::size_t>(n);
        }
    };
    for (;;) {
        pollfd fds[2] = {{master, POLLIN, 0}, {0, POLLIN, 0}};
        poll(fds, 2, 20);
        char chunk[4096];
        if ((fds[0].revents & POLLIN) != 0) {
            const ssize_t n = read(master, chunk, sizeof chunk);
            if (n > 0) {
                const std::string_view bytes(chunk, static_cast<std::size_t>(n));
                panel.receive(bytes, now_ms());
                for (const Frame& frame : extra.feed(bytes)) {
                    const int type = static_cast<int>(frame.type);
                    if (type >= 32 || frame.type == MessageType::HelloAck || frame.type == MessageType::State) {
                        say("{\"frame\":{\"type\":" + std::to_string(type) + ",\"id\":" + std::to_string(frame.command_id) +
                            ",\"payload\":" + json::quote(frame.payload) + "}}");
                    }
                }
            }
        }
        if ((fds[1].revents & (POLLIN | POLLHUP)) != 0) {
            const ssize_t n = read(0, chunk, sizeof chunk);
            if (n <= 0) {
                return 0;
            }
            orders.append(chunk, static_cast<std::size_t>(n));
            for (std::size_t end = orders.find('\n'); end != std::string::npos; end = orders.find('\n')) {
                const std::string order = orders.substr(0, end);
                orders.erase(0, end + 1);
                if (order == "quit") {
                    return 0;
                }
                if (order == "mute") {
                    panel.mute(now_ms());
                } else if (order.rfind("get ", 0) == 0) {
                    asked = api.request("GET", order.substr(4), "", "", 256 * 1024, now_ms());
                } else if (order == "clock") {
                    clock_asked = true;
                    asked = api.request("GET", kClockPath, "", "", 256 * 1024, now_ms());
                } else if (order.rfind("list ", 0) == 0) {
                    panel.open_list(list_of(order.substr(5)), 0, now_ms());
                } else if (order.rfind("send ", 0) == 0) {
                    char* rest = nullptr;
                    Frame frame;
                    frame.type = static_cast<MessageType>(std::strtoul(order.c_str() + 5, &rest, 10));
                    frame.command_id = static_cast<std::uint32_t>(std::strtoul(rest, &rest, 10));
                    frame.sequence = sequence++;
                    frame.payload = *rest == ' ' ? rest + 1 : rest;
                    put(encode_frame(frame));
                }
            }
        }
        const std::uint64_t now = now_ms();
        usb::Reply reply;
        if (asked != 0 && api.take(asked, now, reply)) {
            asked = 0;
            if (clock_asked) {
                clock_asked = false;
                const ClockView clock = parse_clock(reply.body, now);
                say(std::string("{\"clock\":{\"valid\":") + (clock.valid ? "true" : "false") + ",\"minute\":" + std::to_string(clock_minute(clock, now)) + "}}");
            }
            say("{\"got\":{\"status\":" + std::to_string(reply.status) + ",\"body\":" + json::quote(reply.body) + "}}");
        }
        put(panel.tick(now));
        if (now - said_at >= 100) {
            said_at = now;
            say(std::string("{\"shows\":{\"linked\":") + (panel.linked(now) ? "true" : "false") + ",\"leds\":" +
                json::quote(leds_name(panel.led_state(now))) + ",\"mute\":" + json::quote(mute_name(panel.mute_status())) +
                ",\"list\":" + json::quote(list_name(panel.list_state())) + ",\"rows\":" + std::to_string(panel.list().rows.size()) + "}}");
        }
    }
}
