"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter, useParams } from "next/navigation";
import {
  ReactFlow, Background, Controls, MiniMap,
  addEdge, useNodesState, useEdgesState,
  Handle, Position,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  MessageCircle, ShoppingCart, Clock, Zap, Save, Play, Pause,
  ArrowRight, Trash2, Plus, Loader2, Tag, Bell, UserCheck, Settings2, CheckCircle2,
} from "lucide-react";
import { useToast } from "../../components/ToastProvider";

function TriggerNode({ data, selected }) {
  return (
    <div style={{
      background: "linear-gradient(135deg, #4f46e5 0%, #6366f1 100%)",
      color: "#fff", padding: "12px 16px", borderRadius: 12,
      border: selected ? "2px solid #fff" : "1px solid rgba(255,255,255,0.2)",
      minWidth: 200, textAlign: "center",
      boxShadow: "0 8px 24px rgba(79, 70, 229, 0.35)",
    }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginBottom: 4 }}>
        <Zap size={14} />
        <strong style={{ fontSize: 13 }}>{data.label || "Trigger"}</strong>
      </div>
      <div style={{ fontSize: 11, opacity: 0.9 }}>
        {data.keyword ? `Keyword: "${data.keyword}"` : data.description || "When event occurs"}
      </div>
      <Handle type="source" position={Position.Bottom} style={{ background: "#fff" }} />
    </div>
  );
}

function ActionNode({ data, selected }) {
  const colors = {
    message: "#3b82f6",
    condition: "#a855f7",
    add_tag: "#10b981",
    assign_conversation: "#f59e0b",
    send_notification: "#ec4899",
    update_order: "#06b6d4",
    delay: "#eab308",
  };
  const color = colors[data.actionType] || "#6366f1";
  return (
    <div style={{
      background: "var(--bg-card)", padding: "10px 14px", borderRadius: 10,
      border: selected ? `2px solid var(--text-primary)` : `2px solid ${color}`,
      minWidth: 185, textAlign: "center",
      boxShadow: "var(--shadow-sm)",
    }}>
      <Handle type="target" position={Position.Top} style={{ background: color }} />
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginBottom: 4 }}>
        {data.actionType === "message" && <MessageCircle size={12} color={color} />}
        {data.actionType === "condition" && <ArrowRight size={12} color={color} />}
        {data.actionType === "add_tag" && <Tag size={12} color={color} />}
        {data.actionType === "assign_conversation" && <UserCheck size={12} color={color} />}
        {data.actionType === "send_notification" && <Bell size={12} color={color} />}
        {data.actionType === "update_order" && <ShoppingCart size={12} color={color} />}
        {data.actionType === "delay" && <Clock size={12} color={color} />}
        <strong style={{ fontSize: 13, color: "var(--text-primary)" }}>{data.label || "Action"}</strong>
      </div>
      <div style={{ fontSize: 11, color: "var(--text-tertiary)", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {data.message || data.tag || data.value || data.description || "Click to configure"}
      </div>
      <Handle type="source" position={Position.Bottom} style={{ background: color }} />
    </div>
  );
}

const nodeTypes = { trigger: TriggerNode, action: ActionNode };

const NODE_TEMPLATES = [
  { type: "trigger", label: "Keyword Trigger", description: "Customer sends matching keyword", triggerType: "keyword", icon: Zap },
  { type: "trigger", label: "New Conversation", description: "First message from a customer", triggerType: "new_conversation", icon: MessageCircle },
  { type: "action", label: "Condition", description: "Check channel, message, or total", actionType: "condition", icon: ArrowRight },
  { type: "action", label: "Send Message", description: "Send an automated reply", actionType: "message", icon: MessageCircle },
  { type: "action", label: "Add Customer Tag", description: "Tag customer for segmentation", actionType: "add_tag", icon: Tag },
  { type: "action", label: "Assign & Pause AI", description: "Hand off to team member", actionType: "assign_conversation", icon: UserCheck },
  { type: "action", label: "Send Notification", description: "Alert workspace team", actionType: "send_notification", icon: Bell },
  { type: "action", label: "Update Order Status", description: "Update order status", actionType: "update_order", icon: ShoppingCart },
];

let nodeCounter = 100;

export default function FlowBuilderPage() {
  const router = useRouter();
  const params = useParams();
  const toast = useToast();
  const flowId = params?.id;

  const [loading, setLoading] = useState(Boolean(flowId && flowId !== "new"));
  const [saving, setSaving] = useState(false);
  const [flowName, setFlowName] = useState("Untitled Automation Flow");
  const [isActive, setIsActive] = useState(true);
  const [showPalette, setShowPalette] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [showSandbox, setShowSandbox] = useState(false);
  const [sandboxText, setSandboxText] = useState("price");
  const [sandboxChannel, setSandboxChannel] = useState("whatsapp");
  const [sandboxTrace, setSandboxTrace] = useState([]);

  const defaultNodes = [
    {
      id: "trigger_1",
      type: "trigger",
      position: { x: 250, y: 40 },
      data: { label: "Keyword Trigger", triggerType: "keyword", keyword: "price, discount", channel: "all", description: "Triggers when customer sends keyword" },
    },
  ];

  const [nodes, setNodes, onNodesChange] = useNodesState(defaultNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  // Load existing flow when editing
  useEffect(() => {
    if (!flowId || flowId === "new") return;
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/flows/${flowId}`);
        if (!res.ok) throw new Error("Flow not found");
        const { flow } = await res.json();
        if (!active || !flow) return;
        setFlowName(flow.name || "Untitled Flow");
        setIsActive(flow.is_active !== false);
        if (flow.steps?.nodes && Array.isArray(flow.steps.nodes) && flow.steps.nodes.length > 0) {
          setNodes(flow.steps.nodes);
          setEdges(Array.isArray(flow.steps.edges) ? flow.steps.edges : []);
        } else {
          setNodes([
            {
              id: "trigger_1",
              type: "trigger",
              position: { x: 250, y: 40 },
              data: {
                label: flow.trigger_type === "new_conversation" ? "New Conversation" : "Keyword Trigger",
                triggerType: flow.trigger_type || "keyword",
                keyword: Array.isArray(flow.trigger_config?.keywords)
                  ? flow.trigger_config.keywords.join(", ")
                  : (flow.trigger_config?.keyword || ""),
                channel: flow.trigger_config?.channel || "all",
              },
            },
          ]);
        }
      } catch (err) {
        toast.error(err.message || "Could not load flow");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [flowId, setNodes, setEdges, toast]);

  const onConnect = useCallback((connection) => {
    setEdges((eds) => addEdge({ ...connection, animated: true, style: { stroke: "#6366f1", strokeWidth: 2 } }, eds));
  }, [setEdges]);

  const selectedNode = nodes.find((n) => n.id === selectedNodeId) || null;

  const updateSelectedNodeData = (patch) => {
    if (!selectedNodeId) return;
    setNodes((nds) => nds.map((n) => (n.id === selectedNodeId ? { ...n, data: { ...n.data, ...patch } } : n)));
  };

  const addNode = (tpl) => {
    const id = `node_${++nodeCounter}`;
    const newNode = {
      id,
      type: tpl.type,
      position: { x: 220 + (nodes.length % 3) * 40, y: 140 + nodes.length * 90 },
      data: {
        label: tpl.label,
        description: tpl.description,
        actionType: tpl.actionType,
        triggerType: tpl.triggerType,
        channel: "all",
      },
    };
    setNodes((nds) => [...nds, newNode]);
    setSelectedNodeId(id);
    setShowPalette(false);
  };

  const deleteSelectedNode = () => {
    if (!selectedNodeId) return;
    setNodes((nds) => nds.filter((n) => n.id !== selectedNodeId));
    setEdges((eds) => eds.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId));
    setSelectedNodeId(null);
  };

  const runSandboxSimulation = () => {
    const triggerNode = nodes.find((n) => n.type === "trigger");
    const triggerType = triggerNode?.data?.triggerType || "keyword";
    const keywords = (triggerNode?.data?.keyword || "").split(",").map((k) => k.trim()).filter(Boolean);
    const channelFilter = triggerNode?.data?.channel || "all";

    const trace = [];
    const channelOk = channelFilter === "all" || channelFilter === sandboxChannel;
    const triggerMatched =
      channelOk &&
      (triggerType !== "keyword" || keywords.some((kw) => sandboxText.toLowerCase().includes(kw.toLowerCase())));

    trace.push({
      step: triggerNode?.data?.label || "Trigger",
      ok: triggerMatched,
      detail: triggerMatched
        ? `Matched ${triggerType} on ${sandboxChannel}`
        : `Did not match (channel=${sandboxChannel}, keywords=${keywords.join(", ") || "none"})`,
    });

    if (triggerMatched && triggerNode) {
      const nodesById = new Map(nodes.map((n) => [n.id, n]));
      const visited = new Set([triggerNode.id]);
      const queue = edges.filter((e) => e.source === triggerNode.id).map((e) => nodesById.get(e.target)).filter(Boolean);
      while (queue.length > 0) {
        const curr = queue.shift();
        if (!curr || visited.has(curr.id)) continue;
        visited.add(curr.id);
        const d = curr.data || {};
        if (d.actionType === "condition") {
          const actual = d.field === "channel" ? sandboxChannel : sandboxText;
          const val = d.value || "";
          const passed = !val || String(actual).toLowerCase().includes(String(val).toLowerCase());
          trace.push({ step: d.label || "Condition", ok: passed, detail: passed ? `Condition "${d.field || "message"}" passed` : `Condition failed — branch halted` });
          if (!passed) break;
        } else {
          trace.push({ step: d.label || d.actionType, ok: true, detail: d.message || d.tag || d.status || d.description || "Executed" });
        }
        edges.filter((e) => e.source === curr.id).forEach((e) => {
          const next = nodesById.get(e.target);
          if (next && !visited.has(next.id)) queue.push(next);
        });
      }
    }
    setSandboxTrace(trace);
  };

  const saveFlow = async () => {
    if (!flowName.trim()) {
      toast.error("Please enter a flow name");
      return;
    }
    setSaving(true);
    try {
      const triggerNode = nodes.find((n) => n.type === "trigger");
      const triggerType = triggerNode?.data?.triggerType || "keyword";
      const keywords = (triggerNode?.data?.keyword || "").split(",").map((k) => k.trim()).filter(Boolean);
      const triggerConfig = {
        keywords,
        keyword: keywords.join(", "),
        channel: triggerNode?.data?.channel || "all",
      };

      const payload = {
        name: flowName.trim(),
        is_active: isActive,
        trigger_type: triggerType,
        trigger_config: triggerConfig,
        steps: {
          nodes: nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: n.data })),
          edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target })),
        },
      };

      const url = flowId && flowId !== "new" ? `/api/flows/${flowId}` : "/api/flows";
      const method = flowId && flowId !== "new" ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save flow");

      toast.success("Automation flow saved!");
      router.push("/dashboard/flows");
    } catch (e) {
      toast.error(e.message || "Save failed");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
        <Loader2 size={28} className="spin" style={{ color: "var(--accent-primary)" }} />
      </div>
    );
  }

  return (
    <div style={{ height: "calc(100vh - 72px)", display: "flex", flexDirection: "column" }}>
      {/* Toolbar */}
      <div style={{
        padding: "10px 16px", background: "var(--bg-card)", borderBottom: "1px solid var(--border-subtle)",
        display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", zIndex: 10,
      }}>
        <input
          type="text"
          value={flowName}
          onChange={(e) => setFlowName(e.target.value)}
          className="form-input"
          style={{ width: 220, padding: "6px 12px", fontSize: 13 }}
          placeholder="Flow name..."
        />
        <button type="button" onClick={() => setShowPalette(!showPalette)} className="btn btn-secondary btn-sm">
          <Plus size={14} /> Add Node
        </button>
        <button
          type="button"
          onClick={() => setShowSandbox(!showSandbox)}
          className={`btn btn-sm ${showSandbox ? "btn-primary" : "btn-secondary"}`}
        >
          {showSandbox ? <Pause size={14} /> : <Play size={14} />} Test Sandbox
        </button>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-secondary)", cursor: "pointer" }}>
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active
        </label>
        <div style={{ marginInlineStart: "auto", display: "flex", gap: 8 }}>
          <button type="button" onClick={() => router.push("/dashboard/flows")} className="btn btn-secondary btn-sm">
            Cancel
          </button>
          <button type="button" onClick={saveFlow} disabled={saving} className="btn btn-primary btn-sm">
            {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            {saving ? "Saving..." : "Save Flow"}
          </button>
        </div>
      </div>

      {/* Node Palette */}
      {showPalette && (
        <div style={{
          position: "absolute", top: 64, insetInlineStart: 24, zIndex: 30,
          background: "var(--bg-secondary)", border: "1px solid var(--border-medium)",
          borderRadius: 12, padding: 8, boxShadow: "var(--shadow-lg)",
          display: "flex", flexDirection: "column", gap: 4, minWidth: 250,
        }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text-tertiary)", textTransform: "uppercase", padding: "4px 8px" }}>
            Triggers &amp; Actions
          </div>
          {NODE_TEMPLATES.map((tpl, i) => (
            <button
              key={i}
              type="button"
              onClick={() => addNode(tpl)}
              style={{
                background: "none", border: "none", cursor: "pointer", padding: "8px 10px",
                borderRadius: 8, textAlign: "start", display: "flex", alignItems: "center", gap: 10,
                fontSize: 13, color: "var(--text-primary)",
              }}
            >
              <tpl.icon size={15} style={{ color: "var(--accent-primary-light)", flexShrink: 0 }} />
              <div>
                <div style={{ fontWeight: 600 }}>{tpl.label}</div>
                <div style={{ fontSize: 11, color: "var(--text-tertiary)" }}>{tpl.description}</div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Workspace Split: Canvas + Inspector / Sandbox */}
      <div style={{ flex: 1, display: "flex", minHeight: 0, position: "relative" }}>
        <div style={{ flex: 1, position: "relative" }}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, node) => setSelectedNodeId(node.id)}
            onPaneClick={() => setSelectedNodeId(null)}
            nodeTypes={nodeTypes}
            fitView
            style={{ background: "var(--bg-primary)" }}
          >
            <Background gap={18} />
            <Controls />
            <MiniMap />
          </ReactFlow>
        </div>

        {/* Right Panel: Node Inspector or Sandbox */}
        {(selectedNode || showSandbox) && (
          <aside style={{
            width: 310, borderInlineStart: "1px solid var(--border-subtle)",
            background: "var(--bg-secondary)", padding: 16, overflowY: "auto",
            display: "flex", flexDirection: "column", gap: 16,
          }}>
            {selectedNode && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 13 }}>
                    <Settings2 size={15} style={{ color: "var(--accent-primary-light)" }} />
                    Node Inspector
                  </div>
                  <button type="button" onClick={deleteSelectedNode} className="btn btn-secondary btn-sm" style={{ padding: "4px 8px", color: "var(--accent-red)" }}>
                    <Trash2 size={13} />
                  </button>
                </div>

                <div className="form-group">
                  <label className="form-label">Label</label>
                  <input
                    className="form-input"
                    value={selectedNode.data?.label || ""}
                    onChange={(e) => updateSelectedNodeData({ label: e.target.value })}
                  />
                </div>

                {selectedNode.type === "trigger" && (
                  <>
                    <div className="form-group">
                      <label className="form-label">Trigger Type</label>
                      <select
                        className="form-input"
                        value={selectedNode.data?.triggerType || "keyword"}
                        onChange={(e) => updateSelectedNodeData({ triggerType: e.target.value })}
                      >
                        <option value="keyword">Keyword Match</option>
                        <option value="new_conversation">New Conversation</option>
                        <option value="order_created">Order Created</option>
                        <option value="order_status_changed">Order Status Changed</option>
                      </select>
                    </div>
                    {(selectedNode.data?.triggerType || "keyword") === "keyword" && (
                      <div className="form-group">
                        <label className="form-label">Keywords (comma separated)</label>
                        <input
                          className="form-input"
                          placeholder="price, shipping, discount"
                          value={selectedNode.data?.keyword || ""}
                          onChange={(e) => updateSelectedNodeData({ keyword: e.target.value })}
                        />
                      </div>
                    )}
                    <div className="form-group">
                      <label className="form-label">Channel Filter</label>
                      <select
                        className="form-input"
                        value={selectedNode.data?.channel || "all"}
                        onChange={(e) => updateSelectedNodeData({ channel: e.target.value })}
                      >
                        <option value="all">All Channels</option>
                        <option value="whatsapp">WhatsApp</option>
                        <option value="instagram">Instagram</option>
                        <option value="facebook">Facebook Messenger</option>
                        <option value="telegram">Telegram</option>
                      </select>
                    </div>
                  </>
                )}

                {selectedNode.data?.actionType === "message" && (
                  <div className="form-group">
                    <label className="form-label">Reply Message</label>
                    <textarea
                      className="form-input"
                      rows={4}
                      placeholder="Write the message to send..."
                      value={selectedNode.data?.message || ""}
                      onChange={(e) => updateSelectedNodeData({ message: e.target.value })}
                    />
                  </div>
                )}

                {selectedNode.data?.actionType === "add_tag" && (
                  <div className="form-group">
                    <label className="form-label">Customer Tag</label>
                    <input
                      className="form-input"
                      placeholder="e.g. vip, hot-lead"
                      value={selectedNode.data?.tag || ""}
                      onChange={(e) => updateSelectedNodeData({ tag: e.target.value })}
                    />
                  </div>
                )}

                {selectedNode.data?.actionType === "condition" && (
                  <>
                    <div className="form-group">
                      <label className="form-label">Field</label>
                      <select
                        className="form-input"
                        value={selectedNode.data?.field || "message"}
                        onChange={(e) => updateSelectedNodeData({ field: e.target.value })}
                      >
                        <option value="message">Message Text</option>
                        <option value="channel">Channel</option>
                        <option value="order_total">Order Total</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Matches Value</label>
                      <input
                        className="form-input"
                        placeholder="Value to match..."
                        value={selectedNode.data?.value || ""}
                        onChange={(e) => updateSelectedNodeData({ value: e.target.value })}
                      />
                    </div>
                  </>
                )}

                {selectedNode.data?.actionType === "send_notification" && (
                  <div className="form-group">
                    <label className="form-label">Notification Title</label>
                    <input
                      className="form-input"
                      placeholder="Alert title..."
                      value={selectedNode.data?.title || ""}
                      onChange={(e) => updateSelectedNodeData({ title: e.target.value })}
                    />
                  </div>
                )}

                {selectedNode.data?.actionType === "update_order" && (
                  <div className="form-group">
                    <label className="form-label">New Order Status</label>
                    <select
                      className="form-input"
                      value={selectedNode.data?.status || "confirmed"}
                      onChange={(e) => updateSelectedNodeData({ status: e.target.value })}
                    >
                      <option value="confirmed">Confirmed</option>
                      <option value="shipped">Shipped</option>
                      <option value="delivered">Delivered</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {showSandbox && (
              <div style={{ borderTop: selectedNode ? "1px solid var(--border-subtle)" : "none", paddingTop: selectedNode ? 14 : 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 10 }}>Dry-Run Sandbox</div>
                <div className="form-group">
                  <label className="form-label">Sample Channel</label>
                  <select className="form-input" value={sandboxChannel} onChange={(e) => setSandboxChannel(e.target.value)}>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="instagram">Instagram</option>
                    <option value="facebook">Facebook</option>
                    <option value="telegram">Telegram</option>
                  </select>
                </div>
                <div className="form-group">
                  <label className="form-label">Sample Customer Message</label>
                  <input className="form-input" value={sandboxText} onChange={(e) => setSandboxText(e.target.value)} />
                </div>
                <button type="button" onClick={runSandboxSimulation} className="btn btn-primary btn-sm" style={{ width: "100%", justifyContent: "center" }}>
                  <Play size={13} /> Run Dry-Run
                </button>
                {sandboxTrace.length > 0 && (
                  <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 6 }}>
                    {sandboxTrace.map((item, idx) => (
                      <div key={idx} style={{ padding: 8, borderRadius: 8, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", fontSize: 12 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, color: item.ok ? "var(--accent-green)" : "var(--accent-red)" }}>
                          <CheckCircle2 size={12} /> {item.step}
                        </div>
                        <div style={{ color: "var(--text-tertiary)", fontSize: 11, marginTop: 2 }}>{item.detail}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
