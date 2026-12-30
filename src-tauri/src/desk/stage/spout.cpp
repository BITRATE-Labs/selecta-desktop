// The Spout sender behind spout.rs. Spout is BSD 2-Clause, see vendor/.
#include "SpoutDX.h"

namespace {
struct Sender : spoutDX {
    // As SendTexture, but it says when the picture was not handed over, and it
    // frees the lock of a receiver that died while reading.
    bool send(ID3D11Texture2D* picture) {
        D3D11_TEXTURE2D_DESC d;
        picture->GetDesc(&d);
        if (!CheckSender(d.Width, d.Height, d.Format)) return false;
        const bool ours = frame.CheckTextureAccess(m_pSharedTexture);
        if (ours) {
            m_pImmediateContext->CopyResource(m_pSharedTexture, picture);
            m_pImmediateContext->Flush();
            frame.SetNewFrame();
        }
        frame.AllowTextureAccess(m_pSharedTexture);
        return ours;
    }
    ~Sender() { ReleaseSender(); }
};
} // namespace

extern "C" {
void* selecta_spout_open(ID3D11Device* device, const char* name) {
    auto s = new Sender;
    // After a crash Spout still lists the old name while a receiver has it
    // open, and a new sender would become "name_1", which no receiver looks for.
    // The caller has made sure that no other Selecta sends.
    s->sendernames.ReleaseSenderName(name);
    if (s->OpenDirectX11(device) && s->SetSenderName(name)) return s;
    delete s;
    return nullptr;
}
bool selecta_spout_send(void* s, ID3D11Texture2D* picture) { return static_cast<Sender*>(s)->send(picture); }
void selecta_spout_close(void* s) { delete static_cast<Sender*>(s); }
}

// A named input. The receiver thread is the only owner of these D3D objects.
// Release the sender's texture before mapping pixels or waiting for any client.
#include <wrl/client.h>
namespace {
using Microsoft::WRL::ComPtr;
struct Receiver : spoutDX {
    std::string source;
    ComPtr<ID3D11Texture2D> staging, reduced;
    ComPtr<ID3D11ShaderResourceView> levels;
    UINT level = 0;
    D3D11_TEXTURE2D_DESC desc{};
    explicit Receiver(const char* name) : source(name) {}
    ~Receiver() { ReleaseReceiver(); }

    bool prepare(const D3D11_TEXTURE2D_DESC& from) {
        if (staging && from.Width == desc.Width && from.Height == desc.Height &&
            from.Format == desc.Format && !m_bUpdated) return true;
        staging.Reset();
        levels.Reset();
        reduced.Reset();
        desc = from;
        level = 0;
        // Downsample large pictures on the card, before readback. The CPU
        // frame, including alpha, is at most the size of the largest output.
        D3D11_TEXTURE2D_DESC d = {};
        d.Width = from.Width;
        d.Height = from.Height;
        d.Format = from.Format;
        d.SampleDesc.Count = d.MipLevels = d.ArraySize = 1;
        while ((from.Width >> level) > 1920 || (from.Height >> level) > 1080) ++level;
        if (level) {
            d.MipLevels = level + 1;
            d.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
            d.MiscFlags = D3D11_RESOURCE_MISC_GENERATE_MIPS;
            if (FAILED(m_pd3dDevice->CreateTexture2D(&d, nullptr, &reduced)) ||
                FAILED(m_pd3dDevice->CreateShaderResourceView(reduced.Get(), nullptr, &levels))) return false;
            d.MipLevels = 1;
            d.BindFlags = d.MiscFlags = 0;
            d.Width >>= level;
            d.Height >>= level;
        }
        d.Usage = D3D11_USAGE_STAGING;
        d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        return SUCCEEDED(m_pd3dDevice->CreateTexture2D(&d, nullptr, &staging));
    }
    int receive(unsigned char* out, size_t capacity, UINT* width, UINT* height) {
        // Never fall back to the current active sender when the chosen one goes away.
        SetReceiverName(source.c_str());
        if (!ReceiveSenderData() || !m_pSharedTexture || source != m_SenderName) {
            ReleaseReceiver();
            return -1;
        }
        D3D11_TEXTURE2D_DESC d;
        m_pSharedTexture->GetDesc(&d);
        const bool bgra = d.Format == DXGI_FORMAT_B8G8R8A8_UNORM || d.Format == DXGI_FORMAT_B8G8R8A8_UNORM_SRGB;
        if ((!bgra && d.Format != DXGI_FORMAT_R8G8B8A8_UNORM && d.Format != DXGI_FORMAT_R8G8B8A8_UNORM_SRGB) ||
            d.SampleDesc.Count != 1 || d.Width > 8192 || d.Height > 8192 ||
            d.Width * d.Height > 4096 * 2160 || !prepare(d)) return -2;
        UINT w = d.Width >> level, h = d.Height >> level;
        if (!w || !h || w * h * 4 > capacity) return -2;
        if (!frame.CheckTextureAccess(m_pSharedTexture)) return 0;
        const bool fresh = frame.GetNewFrame() || m_bUpdated;
        if (fresh) {
            auto target = level ? reduced.Get() : staging.Get();
            m_pImmediateContext->CopySubresourceRegion(target, 0, 0, 0, 0, m_pSharedTexture, 0, nullptr);
            m_pImmediateContext->Flush();
        }
        frame.AllowTextureAccess(m_pSharedTexture);
        if (!fresh) return 0;
        if (level) {
            m_pImmediateContext->GenerateMips(levels.Get());
            m_pImmediateContext->CopySubresourceRegion(staging.Get(), 0, 0, 0, 0, reduced.Get(), level, nullptr);
        }
        D3D11_MAPPED_SUBRESOURCE data;
        if (FAILED(m_pImmediateContext->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &data))) return -1;
        for (UINT y = 0; y < h; ++y) {
            const auto row = static_cast<const unsigned char*>(data.pData) + y * data.RowPitch;
            auto dst = out + y * w * 4;
            if (!bgra) memcpy(dst, row, w * 4);
            else for (UINT x = 0; x < w * 4; x += 4) {
                dst[x] = row[x+2];
                dst[x+1] = row[x+1];
                dst[x+2] = row[x];
                dst[x+3] = row[x+3];
            }
        }
        m_pImmediateContext->Unmap(staging.Get(), 0);
        *width = w;
        *height = h;
        return 1;
    }
};
} // namespace

extern "C" {
size_t selecta_spout_list(char* names, size_t count) {
    spoutDX probe;
    size_t n = 0;
    for (const auto& name : probe.GetSenderList()) {
        if (n == count) break;
        if (name.empty() || name.size() >= 256) continue;
        memcpy(names + 256 * n++, name.c_str(), name.size() + 1);
    }
    return n;
}
void* selecta_spout_receiver(const char* name) {
    if (!name || !*name || strlen(name) >= 256) return nullptr;
    auto r = new Receiver(name);
    if (r->OpenDirectX11()) return r;
    delete r;
    return nullptr;
}
int selecta_spout_receive(void* r, unsigned char* out, size_t capacity, UINT* width, UINT* height) {
    return static_cast<Receiver*>(r)->receive(out, capacity, width, height);
}
void selecta_spout_release(void* r) { delete static_cast<Receiver*>(r); }
}
