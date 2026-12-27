// Stands in for OBS: another process that reads a Spout sender by name.
// receiver <sender> <seconds> <out.csv> <dump.bgra or -> [graphics card]
// Also keeps the first picture that is not the page's, as <out.csv>.bad.
// Rows: wall ms, what (p picture, o open, a away), number, ms the page drew it.
#include "SpoutDX.h"
#include <cstdio>
#include <vector>
#include <timeapi.h>
#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "d3d11.lib")
static double wall() {
    FILETIME f;
    GetSystemTimePreciseAsFileTime(&f);
    return ((((unsigned long long)f.dwHighDateTime) << 32 | f.dwLowDateTime) - 116444736000000000ULL) / 1e4;
}
int main(int n, char** a) {
    timeBeginPeriod(1);
    spoutDX rx;
    if (n > 5) rx.SetAdapter(atoi(a[5]));
    if (!rx.OpenDirectX11()) return puts("no d3d"), 1;
    rx.SetReceiverName(a[1]);
    FILE* out = fopen(a[3], "w");
    auto dev = rx.GetDX11Device();
    auto ctx = rx.GetDX11Context();
    auto staging = [&](unsigned w, unsigned h) {
        D3D11_TEXTURE2D_DESC d{};
        d.Width = w, d.Height = h, d.MipLevels = d.ArraySize = d.SampleDesc.Count = 1;
        d.Format = DXGI_FORMAT_B8G8R8A8_UNORM, d.Usage = D3D11_USAGE_STAGING, d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        ID3D11Texture2D* t = nullptr;
        dev->CreateTexture2D(&d, nullptr, &t);
        return t;
    };
    auto strip = staging(512, 1);
    D3D11_MAPPED_SUBRESOURCE m;
    const double end = wall() + atof(a[2]) * 1000;
    bool dumped = !strcmp(a[4], "-"), there = false, seen = false, bad = false;
    auto dump = [&](ID3D11Texture2D* t, const char* path) {
        const unsigned w = rx.GetSenderWidth(), h = rx.GetSenderHeight();
        auto whole = staging(w, h);
        ctx->CopyResource(whole, t);
        if (SUCCEEDED(ctx->Map(whole, 0, D3D11_MAP_READ, 0, &m))) {
            FILE* o = fopen(path, "wb");
            for (unsigned y = 0; y < h; y++) fwrite((char*)m.pData + y * m.RowPitch, 4, w, o);
            fclose(o);
            ctx->Unmap(whole, 0);
        }
        whole->Release();
    };
    puts("running"), fflush(stdout);
    for (; wall() < end; Sleep(1)) {
        if (!rx.ReceiveTexture()) {
            if (there) fprintf(out, "%.3f,a,0,0\n", wall());
            there = false;
            continue;
        }
        there = true;
        if (rx.IsUpdated()) {
            fprintf(out, "%.3f,o,%u,%u\n", wall(), rx.GetSenderWidth(), rx.GetSenderHeight());
            continue;
        }
        auto t = rx.GetSenderTexture();
        if (!t || !rx.IsFrameNew()) continue;
        D3D11_BOX b{0, 8, 0, 512, 9, 1};
        ctx->CopySubresourceRegion(strip, 0, 0, 0, 0, t, 0, &b);
        if (FAILED(ctx->Map(strip, 0, D3D11_MAP_READ, 0, &m))) continue;
        // 64 cells of 8 pixels: 20 bits number, 40 bits wall ms, then 1010.
        unsigned long long v = 0;
        for (int i = 0; i < 64; i++) v = v << 1 | (((unsigned char*)m.pData)[(i * 8 + 4) * 4 + 1] > 127);
        ctx->Unmap(strip, 0);
        const bool good = (v & 15) == 10;
        fprintf(out, "%.3f,p,%lld,%llu\n", wall(), good ? (long long)(v >> 44) : -1LL, good ? (v >> 4) & 0xFFFFFFFFFFULL : 0);
        seen |= good;
        if (seen && !good && !bad) bad = true, dump(t, (std::string(a[3]) + ".bad").c_str());
        if (!dumped && wall() > end - 1000) dumped = true, dump(t, a[4]);
    }
    fclose(out);
    // Its own closing sometimes takes ten seconds, and is not what is tested.
    TerminateProcess(GetCurrentProcess(), 0);
}
