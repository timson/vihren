//
// Copyright (C) 2026 Tim Sleptsov
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//

package indexer

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

type Test struct {
	Input          string
	Output         string
	ShouldNotMatch bool `yaml:"should_not_match"`
}

type Rule struct {
	Regexp         string
	Replace        string
	CompiledRegexp *regexp.Regexp
	Tags           []string
	Tests          []Test
}

type Rules struct {
	Rules []Rule
}

// Words from the nltk corpus that use only the letters a-f and are six chars or longer.
var base16RealWords = map[string]bool{
	"accede":   true,
	"bacaba":   true,
	"baccae":   true,
	"beaded":   true,
	"bedded":   true,
	"bedead":   true,
	"bedeaf":   true,
	"decade":   true,
	"deedeed":  true,
	"deface":   true,
	"efface":   true,
	"fabaceae": true,
	"facade":   true,
}

// 5-letter technical/Unix words that happen to contain only Kubernetes safe-alnum characters
// (no vowels a/e/i/o/u/y and no 0/1/3), so they are not mistaken for standalone pod hashes.
var vowellessTechWords = map[string]bool{
	"btrfs": true,
	"chgrp": true,
	"chmod": true,
	"crond": true,
	"httpd": true,
	"https": true,
	"mkdir": true,
	"pgsql": true,
	"rmdir": true,
	"rsync": true,
	"shfmt": true,
	"smtpd": true,
	"tftpd": true,
}

func isDecimal(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isHex(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isDigit := c >= '0' && c <= '9'
		isLowerHex := c >= 'a' && c <= 'f'
		isUpperHex := c >= 'A' && c <= 'F'
		if !isDigit && !isLowerHex && !isUpperHex {
			return false
		}
	}
	return true
}

func hasDigit(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			return true
		}
	}
	return false
}

// isK8sSafeAlnum reports whether s consists exclusively of Kubernetes's SafeEncodeString /
// rand.String alphabet: "bcdfghjklmnpqrstvwxz2456789" (lowercase consonants without y, digits 2,4-9).
func isK8sSafeAlnum(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case 'b', 'c', 'd', 'f', 'g', 'h', 'j', 'k', 'l', 'm',
			'n', 'p', 'q', 'r', 's', 't', 'v', 'w', 'x', 'z',
			'2', '4', '5', '6', '7', '8', '9':
		default:
			return false
		}
	}
	return true
}

func isLowerAlnum(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		isDigit := c >= '0' && c <= '9'
		isLower := c >= 'a' && c <= 'z'
		if !isDigit && !isLower {
			return false
		}
	}
	return true
}

// isStandalonePodSuffix matches a 5-character Kubernetes GenerateName suffix used by
// DaemonSets, Jobs, and ReplicaSets (e.g. "xk2p9", "twzfj").
func isStandalonePodSuffix(s string) bool {
	if len(s) != 5 {
		return false
	}
	if !isK8sSafeAlnum(s) {
		return false
	}
	return !vowellessTechWords[s]
}

// isPairedPodSuffix matches the trailing 5-character pod suffix when preceded by a
// ReplicaSet hash or CronJob timestamp. Slightly broader than standalone to also accept
// non-standard hex/alphanumeric 5-char suffixes containing digits (e.g. "1a2b3").
func isPairedPodSuffix(s string) bool {
	if len(s) != 5 {
		return false
	}
	if isStandalonePodSuffix(s) {
		return true
	}
	return isLowerAlnum(s) && hasDigit(s)
}

// isReplicaSetOrCronHash matches a Deployment ReplicaSet pod-template-hash (6-10 chars of
// K8s SafeEncodeString, 7-10 char hex hash, or 8-10 digit legacy decimal hash) or a CronJob
// unix-minute/timestamp segment (8-10 digits).
func isReplicaSetOrCronHash(s string) bool {
	n := len(s)
	if n < 6 || n > 10 {
		return false
	}
	// Legacy decimal RS hash or CronJob unix timestamp (8-10 digits).
	if n >= 8 && isDecimal(s) {
		return true
	}
	// Modern Kubernetes SafeEncodeString ReplicaSet hash (e.g. "6d8f9b7k4p", "7b9c4d5f8").
	if isK8sSafeAlnum(s) && (n >= 8 || hasDigit(s)) {
		return true
	}
	// Custom/older lowercase hex ReplicaSet hash (7-10 chars).
	if n >= 7 && isHex(s) && !base16RealWords[strings.ToLower(s)] {
		return true
	}
	return false
}

// isStatefulSetOrdinal matches a Kubernetes StatefulSet pod ordinal ("0", "1", ..., "9999").
// Leading zeros (e.g. "01" in "kube-apiserver-node-01") are excluded because Kubernetes
// StatefulSet ordinals never have leading zeros.
func isStatefulSetOrdinal(s string) bool {
	if s == "0" {
		return true
	}
	if len(s) < 1 || len(s) > 4 || s[0] == '0' {
		return false
	}
	return isDecimal(s)
}

// isK8sUID checks whether a segment looks like a Kubernetes pod UID (hyphenated UUID or
// 32-char hex string, or kubelet static pod hash).
func isK8sUID(s string) bool {
	// Standard UUID: 8-4-4-4-12 (36 chars)
	if len(s) == 36 && s[8] == '-' && s[13] == '-' && s[18] == '-' && s[23] == '-' {
		hexOnly := strings.ReplaceAll(s, "-", "")
		return len(hexOnly) == 32 && isHex(hexOnly)
	}
	// Compact 32-char hex UID (some CRI/static pod formats)
	if len(s) == 32 && isHex(s) {
		return true
	}
	return false
}

// stripPodName removes Kubernetes controller-generated uniqueness suffixes from the RIGHT
// end of a pod name, preserving semantic segments (including numbers or IDs in the middle
// such as "xdr-st-12345-xql-engine").
func stripPodName(name string) string {
	components := strings.Split(name, "-")
	n := len(components)
	if n < 2 {
		return name
	}

	last := components[n-1]

	// 1. Deployment (ReplicaSet -> Pod) or CronJob (Job -> Pod):
	//    <workload>-<rs-hash|timestamp>-<5-char-pod-hash>
	if n >= 3 && isPairedPodSuffix(last) && isReplicaSetOrCronHash(components[n-2]) {
		return strings.Join(components[:n-2], "-")
	}

	// 2. StatefulSet: <workload>-<ordinal> (e.g. "vihren-0", "xdr-st-12345-kafka-2")
	if isStatefulSetOrdinal(last) {
		return strings.Join(components[:n-1], "-")
	}

	// 3. DaemonSet / Job / ReplicaSet: <workload>-<5-char-safe-alnum-hash>
	if isStandalonePodSuffix(last) {
		return strings.Join(components[:n-1], "-")
	}

	// 4. Bare / static pod (no recognized controller suffix): keep intact.
	return name
}

// parseK8sContainer parses Kubernetes container identifiers emitted by kubelet/Docker/CRI/gProfiler:
//   - 6 parts: k8s_<container>_<pod>_<namespace>_<uid>_<restartCount>
//   - 5 parts: k8s_<container>_<pod>_<namespace>_<uid>
//   - 4 parts: k8s_<container>_<pod>_<namespace>
//
// Parsing from the right allows <container> itself to contain underscores.
func parseK8sContainer(rawContainer string) (container, pod, namespace string, ok bool) {
	if !strings.HasPrefix(rawContainer, "k8s_") {
		return "", "", "", false
	}
	rest := strings.TrimPrefix(rawContainer, "k8s_")
	parts := strings.Split(rest, "_")
	if len(parts) < 3 {
		return "", "", "", false
	}

	// Trim optional trailing <restartCount> and <uid> from the right.
	end := len(parts)
	if end >= 5 && isDecimal(parts[end-1]) && isK8sUID(parts[end-2]) {
		end -= 2
	} else if end >= 4 && isK8sUID(parts[end-1]) {
		end -= 1
	} else if end == 5 && isDecimal(parts[end-1]) {
		// Fallback for non-UUID pod UIDs (e.g. custom/test UIDs in standard 6-part format:
		// k8s_<container>_<pod>_<namespace>_<uid>_<attempt> -> 5 parts after trimming "k8s_").
		end -= 2
	}

	if end < 3 {
		return "", "", "", false
	}

	namespace = parts[end-1]
	pod = parts[end-2]
	container = strings.Join(parts[:end-2], "_")
	if container == "" || pod == "" || namespace == "" {
		return "", "", "", false
	}
	return container, pod, namespace, true
}

// ContainerAndK8sName parses Kubernetes and ECS container identifiers, returning
// (containerName, workloadName, namespace).
//
// For Kubernetes containers, workloadName is formatted as "<namespace>/<workload>"
// and containerName as "<namespace>/<workload>/<container>".
func ContainerAndK8sName(rawContainer string) (string, string, string) {
	if container, pod, namespace, ok := parseK8sContainer(rawContainer); ok {
		workload := stripPodName(pod)
		envName := fmt.Sprintf("%s/%s", namespace, workload)
		return fmt.Sprintf("%s/%s", envName, container), envName, namespace
	}

	if strings.HasPrefix(rawContainer, "ecs-") {
		// strip the "ecs-" prefix and "-hash" suffix
		rest := strings.TrimPrefix(rawContainer, "ecs-")
		parts := strings.Split(rest, "-")
		if len(parts) == 1 {
			return rawContainer, parts[0], ""
		}
		parts = parts[:len(parts)-1]
		// we strip the revision number (equivalent to stripping the replicaset hash)
		lastIndex := -1
		for index, containerPart := range parts {
			if _, err := strconv.Atoi(containerPart); err == nil {
				lastIndex = index
				break
			}
		}
		if lastIndex <= 0 {
			family := strings.Join(parts, "-")
			return rawContainer, family, ""
		}
		taskFamily := strings.Join(parts[:lastIndex], "-")
		name := strings.Join(parts[lastIndex+1:], "-") // what's left is the name
		if name == "" {
			return taskFamily, taskFamily, ""
		}
		return fmt.Sprintf("%s_%s", name, taskFamily), taskFamily, ""
	}
	return rawContainer, "", ""
}
