"use client"
// app/admin/rituals/edit/[slug]/page.tsx
//
// Admin form to edit an existing Ritual. Same shape as the Add page,
// but loads existing data first and PUTs to /api/rituals/[slug].

import { useState, useEffect } from "react"
import { useRouter, useParams } from "next/navigation"
import { useSession } from "next-auth/react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  ArrowLeft, X, Upload, Plus, GripVertical, Flower2, Image as ImageIcon,
  Package, Search, ListOrdered, Tag, CheckCircle2, AlertCircle, Loader2,
} from "lucide-react"
import Link from "next/link"
import Image from "next/image"
import {
  RitualImageThumb, RitualImagePanel, productImageList,
} from "@/components/admin/RitualProductImagePicker"

interface Step {
  stepNumber: number
  title: string
  description: string
  productId?: string
}

interface SizeLite {
  size: string
  unit: string
  price: number
}

interface ProductLite {
  _id: string
  name: string
  image: string
  price: number
  images?: string[]
  sizes?: SizeLite[]
  // "" = product's default image; otherwise the image URL chosen for this ritual
  selectedImage?: string
  // "" = all sizes (customer chooses); otherwise sizeKey() of the fixed size
  selectedSize?: string
}

// Identifies one size of a product, e.g. "50gm|g". Unit is the last part.
const sizeKey = (s: { size: string; unit: string }) => `${s.size}|${s.unit}`
const formatSize = (s: { size: string; unit: string }) =>
  s.size.toLowerCase().includes(s.unit.toLowerCase()) ? s.size : `${s.size}${s.unit}`

export default function EditRitualPage() {
  const router = useRouter()
  const params = useParams()
  const { data: session } = useSession()
  const originalSlug = params.slug as string

  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState("")

  const [name, setName] = useState("")
  const [slug, setSlug] = useState("")
  const [tagline, setTagline] = useState("")
  const [description, setDescription] = useState("")
  const [heroImage, setHeroImage] = useState("")
  const [color, setColor] = useState("#F3F5EF")
  const [isActive, setIsActive] = useState(true)

  const [steps, setSteps] = useState<Step[]>([])
  const [stepInput, setStepInput] = useState({ title: "", description: "" })

  const [idealFor, setIdealFor] = useState("")

  const [productSearch, setProductSearch] = useState("")
  const [searchResults, setSearchResults] = useState<ProductLite[]>([])
  const [selectedProducts, setSelectedProducts] = useState<ProductLite[]>([])
  // Product whose image picker is open (one at a time)
  const [imagePickerFor, setImagePickerFor] = useState<string | null>(null)

  useEffect(() => {
    if (!session) { router.push("/auth/login"); return }
    fetchRitual()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, originalSlug])

  const fetchRitual = async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/rituals/${originalSlug}`)
      const data = await res.json()
      const r = data.ritual
      if (!r) throw new Error("Not found")

      setName(r.name || "")
      setSlug(r.slug || "")
      setTagline(r.tagline || "")
      setDescription(r.description || "")
      setHeroImage(r.heroImage || "")
      setColor(r.color || "#F3F5EF")
      setIsActive(r.isActive ?? true)
      setSteps((r.steps || []).map((s: any) => ({
        stepNumber: s.stepNumber, title: s.title, description: s.description,
        productId: s.productId?._id || s.productId,
      })))
      setIdealFor((r.idealFor || []).join("\n"))
      const pinned = new Map<string, string>(
        (r.productSizes || []).map((ps: any) => [String(ps.productId), sizeKey(ps)])
      )
      const pinnedImages = new Map<string, string>(
        (r.productImages || []).map((pi: any) => [String(pi.productId), pi.image])
      )
      setSelectedProducts((r.products || []).filter(Boolean).map((p: any) => {
        const key = pinned.get(String(p._id)) || ""
        const sizes: SizeLite[] = p.sizes || []
        const images = productImageList(p)
        const savedImage = pinnedImages.get(String(p._id)) || ""
        return {
          _id: p._id, name: p.name, image: p.image || images[0] || "", price: p.price,
          images,
          // Drop a saved image that no longer belongs to the product.
          selectedImage: images.includes(savedImage) ? savedImage : "",
          sizes,
          // Drop a saved size that no longer exists on the product.
          selectedSize: sizes.some((s) => sizeKey(s) === key) ? key : "",
        }
      }))
    } catch (e) {
      setMessage("error:Error loading ritual.")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const term = productSearch.trim()
    if (term.length < 2) { setSearchResults([]); return }
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/products?search=${encodeURIComponent(term)}&limit=8`)
        const data = await res.json()
        setSearchResults((data.products || data || []).map((p: any) => ({
          _id: p._id, name: p.name, image: p.image, price: p.price,
          images: productImageList(p),
          sizes: p.sizes || [],
        })))
      } catch { setSearchResults([]) }
    }, 300)
    return () => clearTimeout(t)
  }, [productSearch])

  const handleHeroUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append("files", file)
      const res = await fetch("/api/upload", { method: "POST", body: fd })
      const data = await res.json()
      if (data.urls?.[0]) setHeroImage(data.urls[0])
    } catch { setMessage("error:Error uploading image.") }
    finally { setUploading(false); e.target.value = "" }
  }

  const addStep = () => {
    if (!stepInput.title.trim()) { setMessage("error:Step title is required."); return }
    setSteps((prev) => [...prev, { stepNumber: prev.length + 1, title: stepInput.title, description: stepInput.description }])
    setStepInput({ title: "", description: "" })
    setMessage("")
  }
  const removeStep = (idx: number) => {
    setSteps((prev) => prev.filter((_, i) => i !== idx).map((s, i) => ({ ...s, stepNumber: i + 1 })))
  }

  const addProduct = (p: ProductLite) => {
    if (selectedProducts.find((sp) => sp._id === p._id)) return
    setSelectedProducts((prev) => [...prev, p])
    setProductSearch("")
    setSearchResults([])
  }
  const removeProduct = (id: string) => {
    setSelectedProducts((prev) => prev.filter((p) => p._id !== id))
    if (imagePickerFor === id) setImagePickerFor(null)
  }
  const setProductImage = (id: string, url: string) =>
    setSelectedProducts((prev) => prev.map((p) => (p._id === id ? { ...p, selectedImage: url } : p)))
  const setProductSize = (id: string, key: string) =>
    setSelectedProducts((prev) => prev.map((p) => (p._id === id ? { ...p, selectedSize: key } : p)))

  // Fixed sizes chosen by the admin, sent with the ritual.
  const buildProductSizes = () =>
    selectedProducts
      .filter((p) => p.selectedSize)
      .map((p) => {
        const key = p.selectedSize as string
        const i = key.lastIndexOf("|")
        return { productId: p._id, size: key.slice(0, i), unit: key.slice(i + 1) }
      })

  // Images chosen by the admin (only non-default picks are sent).
  const buildProductImages = () =>
    selectedProducts
      .filter((p) => p.selectedImage && p.selectedImage !== p.image)
      .map((p) => ({ productId: p._id, image: p.selectedImage as string }))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !slug.trim()) { setMessage("error:Name and slug are required."); return }
    setSubmitting(true); setMessage("")
    try {
      const res = await fetch(`/api/rituals/${originalSlug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name, slug, tagline, description, heroImage, color, isActive,
          steps,
          idealFor: idealFor.split("\n").map((s) => s.trim()).filter(Boolean),
          products: selectedProducts.map((p) => p._id),
          productSizes: buildProductSizes(),
          productImages: buildProductImages(),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed to update ritual")
      setMessage("success:Ritual updated successfully!")
      setTimeout(() => router.push("/admin/rituals"), 1200)
    } catch (err: any) {
      setMessage(err.message || "error:Error updating ritual.")
    } finally { setSubmitting(false) }
  }

  const isSuccess = message.startsWith("success:")
  const displayMessage = message.replace(/^(success|error):/, "")

  if (loading) {
    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="flex items-center gap-2 text-gray-400 text-sm">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading ritual...
        </div>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-gray-50">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 space-y-6">

        <Link href="/admin/rituals">
          <Button variant="ghost" className="-ml-2 text-gray-500 hover:text-gray-900">
            <ArrowLeft className="w-4 h-4 mr-2" /> Back to rituals
          </Button>
        </Link>

        {/* ── Page header ──────────────────────────────────── */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-700 flex items-center justify-center shrink-0">
            <Flower2 className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Edit ritual</h1>
            <p className="text-sm text-gray-500 mt-0.5">Update this curated routine.</p>
          </div>
        </div>

        {/* ── Form card ────────────────────────────────────── */}
        <div className="bg-white border border-gray-200 rounded-2xl shadow-sm overflow-hidden">
          <form onSubmit={handleSubmit} className="p-6 space-y-6">

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block">
                  Ritual Name *
                </label>
                <Input value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block">
                  Slug *
                </label>
                <Input value={slug} onChange={(e) => setSlug(e.target.value)} required className="font-mono" />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block">
                Tagline <span className="font-normal normal-case text-gray-400">(shown on homepage card)</span>
              </label>
              <Input value={tagline} onChange={(e) => setTagline(e.target.value)} />
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block">
                Description <span className="font-normal normal-case text-gray-400">(shown on ritual page)</span>
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                className="w-full px-3.5 py-2.5 rounded-lg border border-gray-200 bg-white text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
              />
            </div>

            {/* Hero image + color */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
                <div className="flex items-center gap-1.5 mb-3">
                  <ImageIcon className="w-3.5 h-3.5 text-gray-400" />
                  <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Hero image</span>
                </div>

                <label className="text-xs font-medium text-gray-500 mb-1.5 block">Paste image URL</label>
                <div className="flex gap-2">
                  <Input
                    type="url"
                    placeholder="https://example.com/image.jpg"
                    value={heroImage}
                    onChange={(e) => setHeroImage(e.target.value)}
                    className="flex-1 bg-white"
                  />
                  {heroImage && (
                    <Button type="button" variant="outline" size="icon" onClick={() => setHeroImage("")} className="shrink-0">
                      <X className="w-4 h-4" />
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-2 my-3">
                  <div className="flex-1 h-px bg-gray-200" />
                  <span className="text-xs text-gray-400">or</span>
                  <div className="flex-1 h-px bg-gray-200" />
                </div>

                <label className="flex items-center justify-center border-2 border-dashed border-gray-200 rounded-lg p-4 cursor-pointer hover:bg-white hover:border-gray-300 transition-colors">
                  <div className="text-center">
                    <Upload className="w-5 h-5 mx-auto mb-1 text-gray-400" />
                    <p className="text-xs font-medium text-gray-600">
                      {uploading ? "Uploading..." : "Upload from device"}
                    </p>
                    <p className="text-xs text-gray-400 mt-0.5">PNG, JPG up to 5MB</p>
                  </div>
                  <input type="file" accept="image/*" onChange={handleHeroUpload} disabled={uploading} className="hidden" />
                </label>

                {heroImage && (
                  <div className="relative h-28 w-full rounded-lg overflow-hidden border border-gray-200 mt-3">
                    <Image src={heroImage} alt="Hero preview" fill className="object-cover" />
                    <div className="absolute top-2 left-2 bg-black/50 text-white text-[10px] px-2 py-0.5 rounded-full">
                      Preview
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block">
                  Background color (hex)
                </label>
                <div className="flex gap-2">
                  <Input
                    type="color"
                    value={/^#[0-9A-Fa-f]{6}$/.test(color) ? color : "#F3F5EF"}
                    onChange={(e) => setColor(e.target.value)}
                    className="w-11 h-10 p-1 shrink-0"
                  />
                  <Input value={color} onChange={(e) => setColor(e.target.value)} className="flex-1 font-mono text-sm" />
                </div>
                <div className="h-24 w-full rounded-lg mt-2 border border-gray-200" style={{ backgroundColor: color }} />
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-1.5 block">
                Ideal For <span className="font-normal normal-case text-gray-400">(one per line — shown as pills)</span>
              </label>
              <div className="relative">
                <Tag className="w-4 h-4 text-gray-400 absolute left-3 top-3" />
                <textarea
                  value={idealFor}
                  onChange={(e) => setIdealFor(e.target.value)}
                  rows={3}
                  className="w-full pl-9 pr-3.5 py-2.5 rounded-lg border border-gray-200 bg-white text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700"
                  placeholder={"Oily skin\nAcne-prone skin\nTeenagers & young professionals"}
                />
              </div>
            </div>

            {/* Routine steps */}
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
              <div className="flex items-center gap-1.5 mb-3">
                <ListOrdered className="w-3.5 h-3.5 text-gray-400" />
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Routine steps</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  value={stepInput.title}
                  onChange={(e) => setStepInput((p) => ({ ...p, title: e.target.value }))}
                  placeholder="Step title, e.g. Cleanse"
                  className="bg-white"
                />
                <Input
                  value={stepInput.description}
                  onChange={(e) => setStepInput((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Short description"
                  className="bg-white"
                />
              </div>

              <Button type="button" onClick={addStep} variant="outline" size="sm" className="w-full mt-3 bg-white">
                <Plus className="w-4 h-4 mr-1" /> Add step
              </Button>

              {steps.length > 0 && (
                <div className="space-y-2 mt-3 pt-3 border-t border-gray-200 max-h-56 overflow-y-auto">
                  {steps.map((step, i) => (
                    <div key={i} className="flex items-start gap-3 bg-white border border-gray-200 rounded-lg px-3 py-2">
                      <GripVertical className="w-4 h-4 text-gray-300 mt-0.5 shrink-0" />
                      <div className="flex-1 text-sm min-w-0">
                        <span className="font-semibold text-gray-900">{step.stepNumber}. {step.title}</span>
                        {step.description && (
                          <p className="text-gray-400 text-xs mt-0.5">{step.description}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeStep(i)}
                        className="text-gray-400 hover:text-red-600 shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Curated products */}
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
              <div className="flex items-center gap-1.5 mb-3">
                <Package className="w-3.5 h-3.5 text-gray-400" />
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Curated products</span>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Search products by name..."
                  className="bg-white pl-9"
                />
                {searchResults.length > 0 && (
                  <div className="absolute z-10 left-0 right-0 mt-1.5 bg-white border border-gray-200 rounded-lg shadow-md max-h-60 overflow-y-auto">
                    {searchResults.map((p) => (
                      <button
                        key={p._id}
                        type="button"
                        onClick={() => addProduct(p)}
                        className="w-full text-left px-3 py-2.5 hover:bg-emerald-50 flex items-center gap-3 text-sm border-b border-gray-100 last:border-0 transition-colors"
                      >
                        <div className="relative h-8 w-8 shrink-0 rounded-lg overflow-hidden bg-gray-100 border border-gray-200">
                          {p.image && <Image src={p.image} alt={p.name} fill className="object-cover" />}
                        </div>
                        <span className="font-medium text-gray-900 truncate flex-1">{p.name}</span>
                        <span className="text-xs text-gray-400">₹{p.price}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {selectedProducts.length > 0 && (
                <div className="space-y-2 mt-3 pt-3 border-t border-gray-200 max-h-[32rem] overflow-y-auto">
                  {selectedProducts.map((p) => {
                    const images = p.images && p.images.length ? p.images : productImageList(p)
                    const shown = p.selectedImage || p.image
                    const isCustom = !!p.selectedImage && p.selectedImage !== p.image
                    const open = imagePickerFor === p._id
                    return (
                    <div key={p._id} className="bg-white border border-gray-200 rounded-lg px-3 py-2">
                    <div className="flex items-center gap-3">
                      <RitualImageThumb
                        src={shown}
                        alt={p.name}
                        isCustom={isCustom}
                        count={images.length}
                        open={open}
                        onToggle={() => setImagePickerFor(open ? null : p._id)}
                      />
                      <div className="flex-1 min-w-0">
                        <span className="block text-sm text-gray-900 truncate">{p.name}</span>
                        {images.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setImagePickerFor(open ? null : p._id)}
                            className="text-[11px] text-emerald-700 hover:underline"
                          >
                            {isCustom ? "Custom image · change" : `Default image · change (${images.length})`}
                          </button>
                        )}
                      </div>
                      {p.sizes && p.sizes.length > 1 && (
                        <select
                          value={p.selectedSize || ""}
                          onChange={(e) => setProductSize(p._id, e.target.value)}
                          className="h-8 rounded-md border border-gray-200 bg-white px-2 text-xs text-gray-700 focus:outline-none focus:ring-2 focus:ring-emerald-700/20 focus:border-emerald-700 shrink-0"
                          title="Size shown on the ritual page"
                        >
                          <option value="">All sizes (customer chooses)</option>
                          {p.sizes.map((s) => (
                            <option key={sizeKey(s)} value={sizeKey(s)}>
                              Only {formatSize(s)} — ₹{s.price}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        onClick={() => removeProduct(p._id)}
                        className="text-gray-400 hover:text-red-600 shrink-0"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    {open && (
                      <RitualImagePanel
                        productName={p.name}
                        images={images}
                        selected={isCustom ? (p.selectedImage as string) : ""}
                        onSelect={(url) => setProductImage(p._id, url)}
                        onClose={() => setImagePickerFor(null)}
                      />
                    )}
                    </div>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2.5 bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-3">
              <input
                type="checkbox"
                id="isActive"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="w-4 h-4 accent-emerald-700"
              />
              <label htmlFor="isActive" className="text-sm font-medium text-gray-800">
                Active — visible on the homepage
              </label>
            </div>

            {message && (
              <div className={`flex items-center gap-2 px-3.5 py-2.5 rounded-lg text-sm ${
                isSuccess ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600"
              }`}>
                {isSuccess ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                {displayMessage}
              </div>
            )}

            <Button type="submit" disabled={submitting} className="w-full bg-emerald-700 hover:bg-emerald-800">
              {submitting ? "Updating..." : "Update ritual"}
            </Button>
          </form>
        </div>
      </div>
    </main>
  )
}