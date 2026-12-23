import { classifyGpu } from './gpu'

describe('classifyGpu', () => {
    test.each([
        ['ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)', 'software'],
        ['llvmpipe (LLVM 15.0.7, 256 bits)', 'software'],
        ['ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)', 'software'],
        ['ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
        ['ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
        ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'high'],
        ['ANGLE (Intel, Intel(R) Arc(TM) A370M Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
        ['ANGLE (AMD, AMD Radeon(TM) Graphics (renoir, LLVM 15.0.7, DRM 3.49), OpenGL 4.6)', 'mid'],
        ['ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)', 'mid'],
        ['ANGLE (Intel, Intel(R) HD Graphics 4000 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'low'],
        ['ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'low'],
        ['ANGLE (NVIDIA, NVIDIA GeForce GT 710 Direct3D11 vs_5_0 ps_5_0, D3D11)', 'low'],
        ['Adreno (TM) 640', 'mid'],
        ['ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)', 'high'],
        ['Adreno (TM) 530', 'low'],
        ['Mali-G78 MP14', 'mid'],
        ['Mali-G52 MC2', 'low'],
        ['Apple GPU', 'mid'],
        ['PowerVR Rogue GE8320', 'low'],
        ['something new', 'mid'],
        [undefined, 'mid']
    ])('%s → %s', (name, expected) => {
        expect(classifyGpu(name as string)).toBe(expected)
    })
})
