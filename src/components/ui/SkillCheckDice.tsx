/** Animated 3D die display for an already-resolved skill check. */
"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { SkillCheckResult } from "@/lib/engine/skillChecks";

type SkillCheckDiceProps = {
	check: SkillCheckResult;
};

/**
 * Displays and animates a d20 when a narrated skill check appears.
 * @param props The ability check score, target, and outcome to display.
 * @returns An accessible skill-check result card with a Three.js die.
 * @sideEffects Creates and disposes a WebGL renderer and animation frame.
 */
export default function SkillCheckDice({ check }: SkillCheckDiceProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const failed = /fail|miss/i.test(check.outcome);
	const succeeded = /success|pass/i.test(check.outcome);
	const dieColor = failed ? "#fb7185" : succeeded ? "#65e6c1" : "#fbbf24";
	const outcomeColor = failed ? "text-rose-300" : succeeded ? "text-emerald-300" : "text-amber-200";

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) {
			return;
		}

		let renderer: THREE.WebGLRenderer;
		try {
			renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: "low-power" });
		} catch {
			return;
		}
		renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
		renderer.setSize(144, 144, false);
		renderer.outputColorSpace = THREE.SRGBColorSpace;

		const scene = new THREE.Scene();
		const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
		camera.position.set(0, 0, 3.4);
		scene.add(new THREE.AmbientLight(0xffffff, 1.5));
		const keyLight = new THREE.DirectionalLight(0xfff1c2, 4);
		keyLight.position.set(-2, 3, 4);
		scene.add(keyLight);
		const rimLight = new THREE.DirectionalLight(dieColor, 3);
		rimLight.position.set(2, -1, -2);
		scene.add(rimLight);

		const geometry = new THREE.IcosahedronGeometry(0.92, 0);
		const material = new THREE.MeshStandardMaterial({
			color: dieColor,
			metalness: 0.62,
			roughness: 0.3,
			flatShading: true,
			emissive: dieColor,
			emissiveIntensity: 0.12,
		});
		const die = new THREE.Mesh(geometry, material);
		scene.add(die);
		const edgeGeometry = new THREE.EdgesGeometry(geometry);
		const edgeMaterial = new THREE.LineBasicMaterial({ color: "#fff0be", transparent: true, opacity: 0.94 });
		die.add(new THREE.LineSegments(edgeGeometry, edgeMaterial));

		const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const startedAt = performance.now();
		const duration = reducedMotion ? 0 : 1650;
		const finalRotation = { x: Math.PI * 4 + 0.38, y: Math.PI * 3 + 0.56, z: Math.PI * 2 + 0.2 };
		let animationFrame = 0;
		const renderFrame = (now: number) => {
			const progress = duration === 0 ? 1 : Math.min((now - startedAt) / duration, 1);
			const eased = 1 - (1 - progress) ** 4;
			die.rotation.set(finalRotation.x * eased, finalRotation.y * eased, finalRotation.z * eased);
			die.position.y = progress < 1 ? Math.sin(progress * Math.PI * 5) * (1 - progress) * 0.14 : 0;
			renderer.render(scene, camera);
			if (progress < 1) {
				animationFrame = requestAnimationFrame(renderFrame);
			}
		};
		animationFrame = requestAnimationFrame(renderFrame);

		return () => {
			cancelAnimationFrame(animationFrame);
			geometry.dispose();
			edgeGeometry.dispose();
			material.dispose();
			edgeMaterial.dispose();
			renderer.dispose();
		};
	}, [dieColor]);

	return (
		<section aria-live="polite" className="mt-4 overflow-hidden rounded-lg border border-amber-300/25 bg-slate-950/75">
			<div className="flex items-center justify-between gap-2 px-4 pt-3">
				<div className="min-w-0">
					<p className="text-[10px] font-bold uppercase tracking-[0.2em] text-amber-300">Skill check</p>
					<p className="mt-1 truncate text-sm font-semibold text-slate-100">{check.name}</p>
					<p className="mt-1 text-xs text-slate-400">{check.ability} · d20</p>
				</div>
				<div className="relative size-28 shrink-0" aria-hidden="true">
					<canvas ref={canvasRef} className="absolute inset-0 size-full" />
					<span className="pointer-events-none absolute inset-0 flex items-center justify-center font-bold text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">d20</span>
				</div>
			</div>
			<div className="flex items-center justify-between gap-2 border-t border-slate-800 px-4 py-3">
				<p className="text-xs text-slate-400">Score <span className="ml-1 font-bold text-white">{check.result}</span><span className="mx-1 text-slate-600">/</span>{check.target}</p>
				<p className={`text-right text-xs font-bold ${outcomeColor}`}>{check.outcome}</p>
			</div>
		</section>
	);
}